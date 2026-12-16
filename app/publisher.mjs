import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { instagramPublishing, InstagramRejected } from './instagram.mjs';
import { publicationTimeZone, wallMinute } from './time-zone.mjs';

export { publicationTimeZone };
export const connectionKinds = ['telegram', 'vk', 'instagram', 'dzen', 'notifications'];
const labels = { telegram: 'Telegram', vk: 'ВКонтакте', instagram: 'Instagram', dzen: 'Дзен' };
export const automaticChannels = Object.keys(labels);
export function publicationMinute(time = Date.now()) {
  return wallMinute(time, publicationTimeZone);
}

export class PublicationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function seal(key, context, token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

function unseal(key, context, secret) {
  const data = Buffer.from(secret, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}

class Rejected extends Error {}
const botToken = /^[0-9]{5,20}:[A-Za-z0-9_-]{20,128}$/;
const username = /^@[A-Za-z0-9_]{5,32}$/;
const channelId = /^-100[0-9]{4,16}$/;
const chatId = /^-?[1-9][0-9]{0,18}$/;
const groupId = /^[1-9][0-9]{0,17}$/;
const instagramId = /^[1-9][0-9]{0,24}$/;
const userToken = /^[A-Za-z0-9_.-]{16,1024}$/;

export const telegramFits = (text, withImage = false) => typeof text === 'string' && Boolean(text.trim()) &&
  Array.from(text).length <= (withImage ? 1024 : 4096);
export const dzenRelayText = (title, text) => typeof text === 'string' && text.trim() ? `${title}\n\n${text}` : '';

async function telegramCall(http, token, method, data) {
  const multipart = data instanceof FormData;
  const response = await http(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
    headers: multipart ? undefined : { 'Content-Type': 'application/json' },
    body: multipart ? data : JSON.stringify(data),
  });
  const result = await response.json();
  if (result?.ok === false && Number.isInteger(result.error_code) && result.error_code < 500) {
    throw new Rejected(`Telegram отклонил запрос (код ${result.error_code}). Проверьте права бота и адрес чата.`);
  }
  if (!response.ok || result?.ok !== true || !result.result) throw new Error('Telegram confirmation missing');
  return result.result;
}

function imageForm(image, fields = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('photo', new Blob([image.bytes], { type: image.type }), image.type === 'image/png' ? 'post.png' : 'post.jpg');
  return form;
}

async function telegram(http, token, target, text, image) {
  const result = image
    ? await telegramCall(http, token, 'sendPhoto', imageForm(image, { chat_id: target, caption: text }))
    : await telegramCall(http, token, 'sendMessage', { chat_id: target, text, link_preview_options: { is_disabled: true } });
  const { chat, message_id: id } = result;
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Telegram message ID missing');
  if (chat?.type === 'channel' && username.test(`@${chat.username || ''}`)) return `https://t.me/${chat.username}/${id}`;
  if (chat?.type === 'channel' && channelId.test(String(chat.id))) return `https://t.me/c/${String(chat.id).slice(4)}/${id}`;
  return '';
}

async function vkCall(http, token, method, params) {
  const response = await http(`https://api.vk.com/method/${method}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
    body: new URLSearchParams({ ...params, v: '5.199', access_token: token }),
  });
  const data = await response.json();
  if (data?.error && Number.isInteger(data.error.error_code) && ![1, 10].includes(data.error.error_code)) {
    throw new Rejected(`ВКонтакте отклонил запрос (код ${data.error.error_code}). Проверьте права и срок действия ключа.`);
  }
  if (!response.ok || !data?.response) throw new Error('VK confirmation missing');
  return data.response;
}

async function vkPhoto(http, token, group, image) {
  try {
    const endpoint = await vkCall(http, token, 'photos.getWallUploadServer', { group_id: group });
    const upload = new URL(endpoint.upload_url);
    const host = upload.hostname;
    if (upload.protocol !== 'https:' || upload.port || upload.username || upload.password ||
        !['vk.com', 'vk.ru', 'userapi.com'].some((domain) => host === domain || host.endsWith(`.${domain}`))) {
      throw new Rejected('Адрес загрузки изображения ВКонтакте не поддерживается.');
    }
    const response = await http(upload.href, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000), body: imageForm(image) });
    const data = await response.json();
    if (!response.ok || !Number.isSafeInteger(data?.server) || typeof data.photo !== 'string' || typeof data.hash !== 'string') {
      throw new Rejected('ВКонтакте не принял изображение.');
    }
    const saved = await vkCall(http, token, 'photos.saveWallPhoto', { group_id: group, server: data.server, photo: data.photo, hash: data.hash });
    const item = saved[0];
    if (!Number.isSafeInteger(item?.owner_id) || !Number.isSafeInteger(item?.id) || item.id < 1) throw new Error('VK photo missing');
    return `photo${item.owner_id}_${item.id}`;
  } catch (error) {
    if (error instanceof Rejected) throw error;
    throw new Rejected('Не удалось загрузить изображение во ВКонтакте. Назначьте новое время отправки.');
  }
}

async function vk(http, token, job, text) {
  const attachment = job.image ? await vkPhoto(http, token, job.target, job.image) : '';
  const result = await vkCall(http, token, 'wall.post', {
    owner_id: `-${job.target}`, from_group: '1', message: text, guid: job.post_id,
    ...(attachment ? { attachments: attachment } : {}),
  });
  const id = result.post_id;
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('VK post ID missing');
  return `https://vk.com/wall-${job.target}_${id}`;
}

export function createPublisher(db, transaction, { secret = '', http = fetch, image = () => undefined, publicOrigin } = {}) {
  const key = /^[A-Za-z0-9_-]{43}$/.test(secret) ? Buffer.from(secret, 'base64url') : null;
  const instagram = instagramPublishing({ http, key, publicOrigin, image });
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_connections (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, target TEXT NOT NULL, secret TEXT NOT NULL,
      PRIMARY KEY (project_id, kind)
    );
    CREATE TABLE IF NOT EXISTS publication_jobs (
      post_id TEXT NOT NULL, channel TEXT NOT NULL, target TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued', claimed_at INTEGER NOT NULL DEFAULT 0,
      url TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
      notice TEXT NOT NULL DEFAULT 'none', notice_claimed_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (post_id, channel),
      FOREIGN KEY (post_id, channel) REFERENCES post_schedule(post_id, channel) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS publication_jobs_due ON publication_jobs(state, post_id);
    CREATE INDEX IF NOT EXISTS publication_jobs_notices ON publication_jobs(notice, post_id);
  `);
  transaction(() => {
    const existing = new Set(db.prepare('PRAGMA table_info(publication_jobs)').all().map(({ name }) => name));
    const attributes = {
      instagram_container: "TEXT NOT NULL DEFAULT ''",
      instagram_started: 'INTEGER NOT NULL DEFAULT 0',
      instagram_next: 'INTEGER NOT NULL DEFAULT 0',
    };
    for (const [column, type] of Object.entries(attributes)) {
      if (!existing.has(column)) db.exec(`ALTER TABLE publication_jobs ADD COLUMN ${column} ${type}`);
    }
  });
  const connection = db.prepare('SELECT target, secret FROM project_connections WHERE project_id = ? AND kind = ?');
  const list = db.prepare('SELECT kind, target FROM project_connections WHERE project_id = ? ORDER BY kind');
  const save = db.prepare(`INSERT INTO project_connections (project_id, kind, target, secret) VALUES (?, ?, ?, ?)
    ON CONFLICT (project_id, kind) DO UPDATE SET target = excluded.target, secret = excluded.secret`);
  const disconnect = db.prepare('DELETE FROM project_connections WHERE project_id = ? AND kind = ?');
  const byPost = db.prepare('SELECT channel, state, url, error, notice FROM publication_jobs WHERE post_id = ?');
  const status = db.prepare('SELECT state FROM publication_jobs WHERE post_id = ? AND channel = ?');
  const enqueue = db.prepare(`INSERT INTO publication_jobs (post_id, channel, target) VALUES (?, ?, ?)
    ON CONFLICT (post_id, channel) DO UPDATE SET target = excluded.target, state = 'queued', claimed_at = 0, error = '',
    instagram_container = '', instagram_started = 0, instagram_next = 0`);
  const deleteJob = db.prepare('DELETE FROM publication_jobs WHERE post_id = ? AND channel = ?');
  const joinedJobs = `SELECT j.*, p.title, p.content, b.project_id AS project
    FROM publication_jobs j JOIN posts p ON j.post_id = p.id JOIN batches b ON b.id = p.batch_id`;
  const nextPost = db.prepare(`${joinedJobs} JOIN post_schedule s ON s.post_id = j.post_id AND s.channel = j.channel
    WHERE j.state IN ('queued', 'processing') AND s.scheduled_local <= ? AND j.instagram_next <= ?
    ORDER BY s.scheduled_local, j.post_id, j.channel LIMIT 1`);
  const nextNotice = db.prepare(`${joinedJobs} WHERE j.notice = 'queued' ORDER BY j.claimed_at, j.post_id, j.channel LIMIT 1`);
  const claimPost = db.prepare("UPDATE publication_jobs SET state = 'sending', claimed_at = ? WHERE post_id = ? AND channel = ?");
  const claimNotice = db.prepare("UPDATE publication_jobs SET notice = 'sending', notice_claimed_at = ? WHERE post_id = ? AND channel = ?");
  const markPost = db.prepare(`UPDATE publication_jobs SET state = ?, url = ?, error = ?, notice = ?
    WHERE post_id = ? AND channel = ? AND state = 'sending' AND claimed_at = ?`);
  const deferPost = db.prepare(`UPDATE publication_jobs SET state = 'processing', instagram_container = ?, instagram_started = ?, instagram_next = ?
    WHERE post_id = ? AND channel = 'instagram' AND state = 'sending' AND claimed_at = ?`);
  const markNotice = db.prepare(`UPDATE publication_jobs SET notice = ?
    WHERE post_id = ? AND channel = ? AND notice = 'sending' AND notice_claimed_at = ?`);
  const stalePost = db.prepare("UPDATE publication_jobs SET state = 'uncertain', error = ? WHERE state = 'sending' AND claimed_at <= ?");
  const staleNotice = db.prepare("UPDATE publication_jobs SET notice = 'uncertain' WHERE notice = 'sending' AND notice_claimed_at <= ?");
  const resolveJob = db.prepare(`UPDATE publication_jobs SET state = ?, url = COALESCE(?, url), error = '', claimed_at = 0
    WHERE post_id = ? AND channel = ? AND (state = 'uncertain' OR (channel = 'dzen' AND state = 'forwarded' AND ?))`);
  const uncertain = 'Ответ площадки не получен. Проверьте публикацию перед повтором.';

  function ensureEditable(postId, channel) {
    const state = status.get(postId, channel)?.state;
    if (state === 'published') throw new PublicationError(409, 'Этот пост уже опубликован.');
    if (state === 'forwarded') throw new PublicationError(409, 'Пост уже передан в канал-посредник. Проверьте публикацию в Дзене.');
    if (state === 'sending' || state === 'processing') throw new PublicationError(409, 'Пост сейчас отправляется. Обновите через минуту.');
    if (state === 'uncertain') throw new PublicationError(409, uncertain);
  }

  function tokenFor(project, kind, row) {
    try { return unseal(key, `${project}/${kind}`, row.secret); }
    catch { throw new Rejected('Не удалось прочитать ключ. Сохраните подключение заново.'); }
  }

  function checkSeparateDzenChannel(chat, project) {
    if (chat.type !== 'channel' || !username.test(`@${chat.username || ''}`)) {
      throw new Rejected('Для Дзена укажите отдельный публичный канал Telegram, связанный с Синхроботом.');
    }
    const main = connection.get(project, 'telegram')?.target.toLowerCase();
    if (main && (main === `@${chat.username.toLowerCase()}` || main === String(chat.id))) {
      throw new Rejected('Для Дзена укажите отдельный канал Telegram, чтобы записи не дублировались.');
    }
  }

  async function sendInstagram(job, token, text, time) {
    const started = job.instagram_started || time;
    const waitForInstagram = (id) => deferPost.run(id, started, time + 60_000, job.post_id, time);
    let status;
    try {
      if (!job.instagram_container) {
        const id = await instagram.prepare(job, token, text, time);
        waitForInstagram(id);
        return null;
      }
      status = await instagram.status(token, job.instagram_container);
    } catch (error) {
      if (error instanceof InstagramRejected) throw error;
      throw new Rejected('Не удалось подготовить фото в Instagram. Проверьте доступ и назначьте новое время.');
    }
    if (status === 'PUBLISHED') return '';
    if (status === 'IN_PROGRESS' && time - started < 5 * 60_000) {
      waitForInstagram(job.instagram_container);
      return null;
    }
    if (status !== 'FINISHED') throw new Rejected('Instagram не подготовил фото к отправке. Проверьте изображение и назначьте новое время.');
    return instagram.publish(token, job.target, job.instagram_container);
  }

  async function sendPost(job, time) {
    let url = '';
    let error = '';
    let state = 'published';
    try {
      const setting = connection.get(job.project, job.channel);
      if (setting?.target !== job.target) throw new Rejected('Настройки площадки изменились. Укажите новую дату для отправки.');
      const token = tokenFor(job.project, job.channel, setting);
      const text = JSON.parse(job.content)?.[job.channel];
      if (typeof text !== 'string' || !text.trim()) throw new Rejected('Сохраните текст публикации.');
      if (job.channel === 'telegram' && !telegramFits(text, Boolean(job.image))) {
        throw new Rejected(job.image ? 'Сократите подпись к изображению Telegram до 1024 символов.' : 'Сократите текст Telegram до 4096 символов.');
      }
      if (job.channel === 'instagram') {
        const sent = await sendInstagram(job, token, text, time);
        if (sent === null) return;
        url = sent;
      } else if (job.channel === 'dzen') {
        const body = dzenRelayText(job.title, text);
        if (!telegramFits(body, Boolean(job.image))) {
          throw new Rejected(job.image ? 'Сократите заголовок и текст Дзена вместе до 1024 символов.' : 'Сократите заголовок и текст Дзена вместе до 4096 символов.');
        }
        try {
          checkSeparateDzenChannel(await telegramCall(http, token, 'getChat', { chat_id: job.target }), job.project);
        } catch (error) {
          if (error instanceof Rejected) throw error;
          throw new Rejected('Не удалось проверить канал-посредник Дзена. Назначьте новое время отправки.');
        }
        url = await telegram(http, token, job.target, body, job.image);
        state = 'forwarded';
      } else if (job.channel === 'telegram') url = await telegram(http, token, job.target, text, job.image);
      else url = await vk(http, token, job, text);
    } catch (failure) {
      const rejected = failure instanceof Rejected || failure instanceof InstagramRejected;
      state = rejected ? 'failed' : 'uncertain';
      error = rejected ? failure.message : uncertain;
    }
    const notice = state === 'published' && connection.get(job.project, 'notifications') ? 'queued' : 'none';
    markPost.run(state, url, error, notice, job.post_id, job.channel, time);
  }

  async function sendNotice(job, time) {
    let state = 'sent';
    try {
      const setting = connection.get(job.project, 'notifications');
      if (!setting) throw new Rejected('Уведомления отключены.');
      const token = tokenFor(job.project, 'notifications', setting);
      const text = [`Пост опубликован в ${labels[job.channel]}.`, job.title, job.url || 'Проверьте публикацию на площадке.'].join('\n');
      await telegram(http, token, setting.target, text);
    } catch (error) {
      state = error instanceof Rejected ? 'failed' : 'uncertain';
    }
    markNotice.run(state, job.post_id, job.channel, time);
  }

  return {
    enabled: Boolean(key),
    instagramMedia: instagram.media,
    settings(project) {
      const connections = Object.fromEntries(list.all(project).map(({ kind, target }) => [kind, { target }]));
      return { enabled: Boolean(key), connections };
    },
    async checkConnection(project, kind) {
      const setting = key && connection.get(project, kind);
      if (!setting) throw new PublicationError(409, 'Сначала сохраните подключение.');
      try {
        const token = tokenFor(project, kind, setting);
        if (kind === 'instagram') return { message: await instagram.check(token, setting.target) };
        if (kind === 'vk') {
          const result = await vkCall(http, token, 'groups.getById', { group_ids: setting.target });
          const groups = Array.isArray(result) ? result : result.groups;
          if (!groups?.some((group) => String(group.id) === setting.target)) throw new Rejected('Не найдено указанное сообщество.');
          return { message: 'Сообщество доступно. Право публикации подтвердит пробный пост.' };
        }
        const bot = await telegramCall(http, token, 'getMe', {});
        const chat = await telegramCall(http, token, 'getChat', { chat_id: setting.target });
        if (kind === 'notifications') return { message: 'Бот видит чат. Доставку подтвердит первое уведомление.' };
        if (kind === 'dzen') checkSeparateDzenChannel(chat, project);
        if (chat.type !== 'channel') throw new Rejected('Укажите адрес канала Telegram.');
        const member = await telegramCall(http, token, 'getChatMember', { chat_id: setting.target, user_id: bot.id });
        if (member.status !== 'creator' && !(member.status === 'administrator' && member.can_post_messages)) {
          throw new Rejected('Добавьте бота администратором канала с правом публикации.');
        }
        return { message: kind === 'dzen' ? 'Канал-посредник доступен. Перенос в Дзен подтвердит пробный пост.' : 'Канал найден. У бота есть право публиковать.' };
      } catch (error) {
        const message = error instanceof Rejected || error instanceof InstagramRejected ? error.message : 'Площадка пока не ответила на проверку. Попробуйте ещё раз.';
        throw new PublicationError(422, message);
      }
    },
    saveConnection(project, kind, target, token) {
      if (!key) throw new PublicationError(503, 'Администратор студии ещё не настроил хранилище ключей.');
      const validTarget = {
        vk: () => groupId.test(target),
        telegram: () => username.test(target) || channelId.test(target),
        instagram: () => instagramId.test(target),
        dzen: () => username.test(target),
        notifications: () => chatId.test(target),
      };
      if (kind === 'instagram' && !instagram.enabled) throw new PublicationError(400, 'Для Instagram нужен кабинет с действующим HTTPS.');
      if (!validTarget[kind]?.()) throw new PublicationError(400, 'Проверьте адрес площадки или числовой ID.');
      if (kind === 'dzen' || kind === 'telegram') {
        const other = connection.get(project, kind === 'dzen' ? 'telegram' : 'dzen');
        if (other?.target.toLowerCase() === target.toLowerCase()) {
          throw new PublicationError(400, 'Для Дзена укажите отдельный публичный канал Telegram.');
        }
      }
      const value = token ? seal(key, `${project}/${kind}`, token) : connection.get(project, kind)?.secret;
      if (!value || (token && !(['vk', 'instagram'].includes(kind) ? userToken : botToken).test(token))) {
        throw new PublicationError(400, 'Укажите действительный ключ доступа.');
      }
      save.run(project, kind, target, value);
    },
    disconnect: (project, kind) => disconnect.run(project, kind),
    publications: (postId) => Object.fromEntries(byPost.all(postId).map(({ channel, ...job }) => [channel, job])),
    queue(postId, channel, project) {
      if (!automaticChannels.includes(channel)) throw new PublicationError(400, 'Эту площадку можно добавить в календарь для ручной публикации.');
      if (channel === 'instagram' && !instagram.enabled) throw new PublicationError(400, 'Для Instagram нужен кабинет с действующим HTTPS.');
      ensureEditable(postId, channel);
      const setting = key && connection.get(project, channel);
      if (!setting) throw new PublicationError(400, `Подключите ${labels[channel]} в настройках проекта.`);
      enqueue.run(postId, channel, setting.target);
    },
    cancel(postId, channel) {
      ensureEditable(postId, channel);
      deleteJob.run(postId, channel);
    },
    resolve(postId, channel, published, url = '') {
      const link = channel === 'dzen' && published ? url : null;
      if (!resolveJob.run(published ? 'published' : 'failed', link, postId, channel, Number(published)).changes) {
        throw new PublicationError(409, 'Статус уже изменился. Откройте расписание заново.');
      }
    },
    async run(time = Date.now()) {
      if (!key) return 0;
      const entered = Date.now();
      const timeout = time - 120_000;
      transaction(() => {
        stalePost.run(uncertain, timeout);
        staleNotice.run(timeout);
      });
      let completed = 0;
      for (; completed < 12; completed++) {
        const claimedAt = time + (Date.now() - entered);
        const job = transaction(() => {
          const notice = nextNotice.get();
          if (notice) {
            claimNotice.run(claimedAt, notice.post_id, notice.channel);
            return { ...notice, isNotice: true };
          }
          const post = nextPost.get(publicationMinute(time), claimedAt);
          if (!post) return;
          claimPost.run(claimedAt, post.post_id, post.channel);
          return { ...post, image: image(post.post_id) };
        });
        if (!job) break;
        if (job.isNotice) await sendNotice(job, claimedAt);
        else await sendPost(job, claimedAt);
      }
      return completed;
    },
  };
}
