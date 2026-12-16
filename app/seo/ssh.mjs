// SSH-доступ к сайту (npm ssh2): выполнение команд, файлы через SFTP, запись с бэкапом.
// Все пути файловых операций — строго внутри web_root.
import { posix } from 'node:path';
import ssh2 from 'ssh2';
import { shellQuote } from './util.mjs';

const { Client } = ssh2;
export const execTimeout = 20_000;
export const outputLimit = 64 * 1024;
export const readLimit = 512 * 1024;

export class SshError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function normalizeRoot(webRoot) {
  const root = String(webRoot || '').trim();
  if (!/^\/[\w./-]*$/.test(root)) throw new SshError('Укажите корень сайта абсолютным путём из латиницы, цифр, «.», «_», «-», например /var/www/site.');
  return posix.normalize(root).replace(/\/+$/, '') || '/';
}

// Путь внутри корня сайта; любые выходы через ../, абсолютные пути вне корня и NUL отклоняются.
export function resolveInside(webRoot, path = '') {
  const root = normalizeRoot(webRoot);
  const value = String(path ?? '');
  if (value.includes('\0')) throw new SshError('Недопустимый путь.');
  const full = posix.normalize(value.startsWith('/') ? value : posix.join(root, value)).replace(/\/+$/, '') || '/';
  if (root === '/' ? !full.startsWith('/') : full !== root && !full.startsWith(root + '/')) {
    throw new SshError('Путь должен находиться внутри корня сайта.', 403);
  }
  return full;
}

const insideRoot = (root, full) => root === '/' || full === root || full.startsWith(root + '/');

export function connect({ host, port = 22, username, authType = 'key' }, secret, { timeout = 15_000 } = {}) {
  if (!host || !username) return Promise.reject(new SshError('SSH не настроен: укажите хост и пользователя.'));
  if (!secret) return Promise.reject(new SshError('SSH не настроен: нет ключа или пароля.'));
  return new Promise((resolve, reject) => {
    const client = new Client();
    client.once('ready', () => resolve(client));
    client.once('error', (error) => {
      const level = error?.level === 'client-authentication' ? 'Сервер не принял ключ или пароль.' : error?.code === 'ENOTFOUND' ? 'Хост не найден.' :
        /timed out/i.test(error?.message || '') ? 'Сервер не ответил вовремя.' : 'Не удалось подключиться по SSH.';
      reject(new SshError(level, 502));
    });
    try {
      client.connect({
        host, port: Number(port) || 22, username, readyTimeout: timeout, keepaliveInterval: 0,
        ...(authType === 'password' ? { password: secret, tryKeyboard: false } : { privateKey: secret }),
      });
    } catch {
      reject(new SshError('Не удалось прочитать приватный ключ SSH.'));
    }
  });
}

export function exec(client, command, { timeout = execTimeout, limit = outputLimit, stdin } = {}) {
  return new Promise((resolve, reject) => {
    client.exec(command, (error, stream) => {
      if (error) return reject(new SshError('Сервер не дал выполнить команду.', 502));
      let stdout = '';
      let stderr = '';
      let truncated = false;
      const add = (current, chunk) => {
        if (current.length >= limit) { truncated = true; return current; }
        const next = current + chunk.toString('utf8');
        if (next.length > limit) truncated = true;
        return next.slice(0, limit);
      };
      const timer = setTimeout(() => {
        try { stream.signal?.('KILL'); } catch {}
        stream.close();
        resolve({ code: 124, stdout, stderr: stderr + '\nКоманда остановлена по таймауту 20 с.', timedOut: true, truncated });
      }, timeout);
      stream.on('data', (chunk) => { stdout = add(stdout, chunk); });
      stream.stderr.on('data', (chunk) => { stderr = add(stderr, chunk); });
      stream.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 0, stdout, stderr, truncated }); });
      if (stdin !== undefined) stream.end(stdin);
    });
  });
}

const sftpOf = (client) => new Promise((resolve, reject) => client.sftp((error, sftp) => (error ? reject(new SshError('SFTP недоступен на сервере.', 502)) : resolve(sftp))));
const call = (sftp, method, ...args) => new Promise((resolve, reject) => sftp[method](...args, (error, result) => (error ? reject(error) : resolve(result))));

async function realInside(sftp, root, full) {
  const realRoot = await call(sftp, 'realpath', root).catch(() => root);
  const real = await call(sftp, 'realpath', full).catch(() => null);
  if (real && !insideRoot(realRoot, real)) throw new SshError('Путь ведёт за пределы корня сайта (ссылка).', 403);
  return real || full;
}

export async function listOrRead(client, webRoot, path) {
  const root = normalizeRoot(webRoot);
  const full = resolveInside(root, path || root);
  const sftp = await sftpOf(client);
  try {
    await realInside(sftp, root, full);
    const stat = await call(sftp, 'stat', full).catch(() => { throw new SshError('Файл или папка не найдены.', 404); });
    if (stat.isDirectory()) {
      const list = await call(sftp, 'readdir', full);
      const entries = list.map((item) => ({ name: item.filename, type: item.attrs.isDirectory() ? 'dir' : item.attrs.isSymbolicLink?.() ? 'link' : 'file', size: item.attrs.size }))
        .sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name)).slice(0, 1000);
      return { path: full, entries };
    }
    if (stat.size > readLimit) throw new SshError('Файл больше 512 КБ — откройте его другим способом.', 413);
    const content = await call(sftp, 'readFile', full);
    return { path: full, content: content.toString('utf8'), size: stat.size };
  } finally { sftp.end(); }
}

// Служебная папка сервиса — в домашнем каталоге SSH-пользователя, вне web_root (веб-сервер её не отдаёт).
// Если домашний каталог совпадает с корнем сайта или лежит внутри него (chroot-хостинг) — /tmp/amp-content-<kind>.
export async function serviceDir(client, kind, webRoot) {
  const sftp = await sftpOf(client);
  let home;
  let realRoot = webRoot ? normalizeRoot(webRoot) : '';
  try {
    home = await call(sftp, 'realpath', '.');
    if (realRoot) realRoot = await call(sftp, 'realpath', realRoot).catch(() => realRoot);
  } finally { sftp.end(); }
  if (!home?.startsWith('/')) throw new SshError('Не удалось определить домашний каталог SSH-пользователя.', 502);
  home = home.replace(/\/+$/, '') || '/';
  const homeInRoot = realRoot && (realRoot === '/' || home === realRoot || home.startsWith(realRoot + '/'));
  const base = homeInRoot ? `/tmp/amp-content-${kind}` : `${home === '/' ? '' : home}/.amp-content/${kind}`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  const dir = `${base}/${stamp}-${Math.random().toString(36).slice(2, 8)}`;
  const made = await exec(client, `mkdir -p ${shellQuote(dir)} && chmod 700 ${shellQuote(base.replace(/\/[^/]+$/, '') === '/tmp' ? base : base.replace(/\/[^/]+$/, ''))}`);
  if (made.code !== 0) throw new SshError('Не удалось создать служебную папку в домашнем каталоге.', 502);
  return dir;
}

export async function writeWithBackup(client, webRoot, path, content) {
  const root = normalizeRoot(webRoot);
  const full = resolveInside(root, path);
  if (full === root) throw new SshError('Укажите путь к файлу.');
  const sftp = await sftpOf(client);
  try {
    await realInside(sftp, root, posix.dirname(full));
    await realInside(sftp, root, full);
    let backup = null;
    const existing = await call(sftp, 'readFile', full).catch(() => null);
    if (existing) {
      // Бэкап — вне корня сайта: ~/.amp-content/backups/<время>/<путь от корня>.
      const relative = posix.relative(root, full);
      const dir = await serviceDir(client, 'backups', root);
      const parent = posix.dirname(`${dir}/${relative}`);
      if (parent !== dir) await exec(client, `mkdir -p ${shellQuote(parent)}`);
      backup = `${dir}/${relative}`;
      await call(sftp, 'writeFile', backup, existing);
    }
    await call(sftp, 'writeFile', full, Buffer.from(content));
    return { ok: true, backup };
  } finally { sftp.end(); }
}

export async function upload(client, files) {
  const sftp = await sftpOf(client);
  try {
    for (const { path, bytes } of files) await call(sftp, 'writeFile', path, bytes);
  } finally { sftp.end(); }
}

export async function readRemote(client, path) {
  const sftp = await sftpOf(client);
  try { return await call(sftp, 'readFile', path).catch(() => null); } finally { sftp.end(); }
}

export async function withSsh(settings, secret, action) {
  const client = await connect(settings, secret);
  try { return await action(client); } finally { client.end(); }
}

export const cdRoot = (webRoot, command) => (webRoot ? `cd ${shellQuote(normalizeRoot(webRoot))} && ${command}` : command);
