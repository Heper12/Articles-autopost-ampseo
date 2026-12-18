import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { aiConfig } from './ai-settings.mjs';
import { recordUsage, usageContext } from './ai-usage.mjs';
import { imageInfo, imageLimit } from './media.mjs';
import { publicationTimeZone, wallMinute } from './time-zone.mjs';

const endpoint = 'https://api.z.ai/api/paas/v4/images/generations';
const expireAfter = 24 * 60 * 60_000;
const workingLifetime = 4 * 60_000;
const inputLimit = 12 * 1024 * 1024;
const converterPath = fileURLToPath(new URL('./image-jpeg.py', import.meta.url));
const conversionIssue = 'Не удалось подготовить файл изображения для публикации.';
const interrupted = 'Генерация прервалась. Можно запросить изображение ещё раз.';
class ImageIssue extends Error {}
class ProviderRejected extends ImageIssue {}

async function limitedBytes(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new ImageIssue('Файл провайдера отсутствует или превышает допустимый размер.');
  }
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    if (length > limit) throw new ImageIssue('Файл провайдера превышает допустимый размер.');
    parts.push(part);
  }
  return Buffer.concat(parts, length);
}

// maxSide — длинная сторона результата (по умолчанию 1280 — посты; статьи сайта — 1920 без потери чёткости).
export function normalizeImage(bytes, python = process.platform === 'win32' ? 'python' : '/usr/bin/python3', maxSide = 1280) {
  return new Promise((resolve, reject) => {
    const child = execFile(python, ['-I', converterPath, String(maxSide)], {
      encoding: 'buffer', timeout: 15_000, maxBuffer: imageLimit, windowsHide: true,
    }, (error, jpg) => {
      if (error || !imageInfo(jpg, 'image/jpeg')?.supported) reject(new ImageIssue(conversionIssue));
      else resolve({type: 'image/jpeg', bytes: jpg});
    });
    child.stdin.on('error', () => reject(new ImageIssue(conversionIssue)));
    child.stdin.end(bytes);
  });
}

export async function generateZaiImage(apiKey, prompt, http = fetch, normalize = normalizeImage) {
  const response = await http(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: aiConfig().images.model || 'glm-image', prompt, size: '1024x1024' }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    const errorType = [400,401,403,404,413,422,429].includes(response.status) ? ProviderRejected : ImageIssue;
    throw new errorType(`Z.AI вернул ошибку генерации изображения (HTTP ${response.status}).`);
  }
  const result = JSON.parse((await limitedBytes(response, 64 * 1024)).toString('utf8'));
  const address = URL.parse(result.data?.[0]?.url);
  if (address?.protocol !== 'https:' || address.username || address.password) {
    throw new ImageIssue('Z.AI не вернул ссылку на изображение.');
  }
  // Only the fixed generation endpoint receives the API key. Signed file URLs stay on the server.
  const download = await http(address.href, { redirect: 'error', signal: AbortSignal.timeout(40_000) });
  if (!download.ok) {
    await download.body?.cancel();
    throw new ImageIssue('Не удалось скачать готовое изображение Z.AI.');
  }
  recordUsage({ kind: 'image', model: aiConfig().images.model || 'glm-image', images: 1 });
  return normalize(await limitedBytes(download, inputLimit));
}

export function createZaiImages(db, RequestError, {
  enabled, defaultLimit = 10, debitImage, rejectImage, generate, clock = Date.now,
}) {
  // enabled/defaultLimit могут быть функциями — тогда читаются при каждом обращении (настройки «ИИ и ключи»).
  const isEnabled = typeof enabled === 'function' ? enabled : () => enabled;
  const limitOf = typeof defaultLimit === 'function' ? defaultLimit : () => defaultLimit;
  if (typeof defaultLimit !== 'function' && (!Number.isInteger(defaultLimit) || defaultLimit < 0 || defaultLimit > 10000)) {
    throw new Error('IRINOCHI_IMAGE_MONTHLY_LIMIT must be an integer between 0 and 10000');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS image_limits (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, amount INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS image_usage (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, month TEXT NOT NULL,
    used INTEGER NOT NULL, PRIMARY KEY(project_id, month)
  );
  CREATE TABLE IF NOT EXISTS zai_image_jobs (
    id TEXT PRIMARY KEY, post_id TEXT NOT NULL UNIQUE REFERENCES posts(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, prompt TEXT NOT NULL, state TEXT NOT NULL, created_ms INTEGER NOT NULL,
    error TEXT, type TEXT, bytes BLOB
  );`);
  const state = db.prepare('SELECT id, prompt, state, error FROM zai_image_jobs WHERE post_id=? AND revision=? AND created_ms>=?');
  const reader = db.prepare("SELECT type, bytes FROM zai_image_jobs WHERE id=? AND post_id=? AND revision=? AND state='done' AND created_ms>=?");
  const fail = db.prepare("UPDATE zai_image_jobs SET state='failed',error=? WHERE id=? AND state='working'");
  const finish = db.prepare("UPDATE zai_image_jobs SET state='done',type=?,bytes=? WHERE id=? AND state='working'");
  const purge = db.prepare('DELETE FROM zai_image_jobs WHERE created_ms<?');
  const expired = db.prepare("UPDATE zai_image_jobs SET state='failed',error=? WHERE state='working' AND created_ms<?");
  function cleanup() {
    const now = clock();
    expired.run(interrupted, now - workingLifetime);
    purge.run(now - expireAfter);
  }
  cleanup();
  const timer = setInterval(cleanup, 60 * 60_000);
  timer.unref();

  function quota(projectId) {
    const month = wallMinute(clock(), publicationTimeZone).slice(0,7);
    const limit = db.prepare('SELECT amount FROM image_limits WHERE project_id=?').get(projectId)?.amount ?? limitOf();
    const used = db.prepare('SELECT used FROM image_usage WHERE project_id=? AND month=?').get(projectId,month)?.used ?? 0;
    return { month, limit, used };
  }
  function setLimit(projectId,limit) {
    if (!Number.isInteger(limit) || limit < 0 || limit > 10000) throw new RequestError(400,'Лимит изображений должен быть целым числом от 0 до 10 000.');
    db.prepare('INSERT INTO image_limits VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET amount=excluded.amount').run(projectId,limit);
  }
  function imageState(post) {
    expired.run(interrupted, clock() - workingLifetime);
    return state.get(post.id, post.revision, clock() - expireAfter) || { state: 'idle' };
  }
  // The caller owns the transaction that checks access/revision and reserves this attempt.
  function startImage(post, prompt, projectId) {
    if (!isEnabled()) throw new RequestError(503,'Для проекта не подключена генерация изображений.');
    const existing = imageState(post);
    if (existing.state === 'working') {
      if (existing.prompt === prompt) return existing;
      throw new RequestError(409,'Изображение уже создаётся. Дождитесь результата.');
    }
    const {month, used, limit} = quota(projectId);
    if (used >= limit) throw new RequestError(429,'Месячный лимит запросов изображений исчерпан. Обратитесь к владельцу кабинета.');
    if (db.prepare("SELECT COUNT(*) AS count FROM zai_image_jobs WHERE state='working'").get().count >= 3) {
      throw new RequestError(429,'Сейчас создаются другие изображения. Попробуйте через минуту.');
    }
    const id = randomUUID();
    const callId = debitImage(projectId);
    db.prepare('INSERT INTO image_usage VALUES (?,?,1) ON CONFLICT(project_id,month) DO UPDATE SET used=used+1').run(projectId,month);
    db.prepare('DELETE FROM zai_image_jobs WHERE post_id=?').run(post.id);
    db.prepare("INSERT INTO zai_image_jobs (id,post_id,revision,prompt,state,created_ms) VALUES (?,?,?,?,'working',?)")
      .run(id,post.id,post.revision,prompt,clock());
    setImmediate(async () => {
      // A rolled-back reservation cannot dispatch. Never automatically repeat a paid request after a timeout or restart.
      if (!db.prepare("SELECT 1 FROM zai_image_jobs WHERE id=? AND state='working'").get(id)) return;
      try {
        const image = await usageContext.run({ projectId }, () => generate(prompt));
        finish.run(image.type,image.bytes,id);
      } catch (error) {
        if (error instanceof ProviderRejected) rejectImage(callId);
        fail.run(error instanceof ImageIssue ? error.message : 'Не удалось получить изображение от Z.AI. Попробуйте позднее.',id);
      }
    });
    return imageState(post);
  }
  function imageBytes(post,id) {
    const row = reader.get(id,post.id,post.revision,clock()-expireAfter);
    if (!row) throw new RequestError(409,'Предпросмотр уже недоступен. Создайте изображение заново.');
    return row;
  }
  return { get enabled() { return isEnabled(); }, quota, setLimit, startImage, imageState, imageBytes,
    discardImage: id => db.prepare('DELETE FROM zai_image_jobs WHERE id=?').run(id) };
}
