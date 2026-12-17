import { createServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { channels, createPlan, markTopics, mode, model, provider, providerName, ProviderRateLimit, refreshProvider, rewritePost, writePosts } from './generator.mjs';
import { xlsx } from './export.mjs';
import { editorialReview } from './generator.mjs';
import { editorialChecks } from './editorial.mjs';
import { clientAccounts, clientCookie, clientToken } from './clients.mjs';
import { materialTariffs } from './material-tariffs.mjs';
import { createContentBudget } from './content-budget.mjs';
import { automaticChannels, connectionKinds, createPublisher, dzenRelayText, publicationMinute, publicationTimeZone, PublicationError, telegramFits } from './publisher.mjs';
import { imageInfo, imageLimit, imageTypes, postImages } from './media.mjs';
import { instagramContentIssue } from './instagram.mjs';
import { createStudioQueue, pilotProvider } from './studio-queue.mjs';
import { createZaiImages, generateZaiImage } from './zai-images.mjs';
import { calendarRange, convertWallMinute, validTimeZone, wallMinute } from './time-zone.mjs';
import { createSeo } from './seo/api.mjs';
import { loadKey } from './seo/crypto.mjs';
import { aiConfig, createAiSettings } from './ai-settings.mjs';
import { createAiUsage } from './ai-usage.mjs';

const port = Number(process.env.IRINOCHI_PORT || 4310);
const address = `http://127.0.0.1:${port}`;
const publicAddress = process.env.IRINOCHI_PUBLIC_ORIGIN?.trim();
const publicUrl = publicAddress ? URL.parse(publicAddress) : null;
const passenger = process.env.IRINOCHI_PASSENGER === '1';
const sprinthostProxy = passenger && process.env.IRINOCHI_SPRINTHOST_PROXY === '1';
if (publicAddress && (publicUrl?.protocol !== 'https:' || publicUrl.origin !== publicAddress.replace(/\/$/, ''))) {
  throw new Error('IRINOCHI_PUBLIC_ORIGIN must be an HTTPS origin such as https://content.ampseo.ru.');
}
if (passenger && !publicUrl) throw new Error('IRINOCHI_PUBLIC_ORIGIN is required on shared hosting.');

const login = process.env.IRINOCHI_LOGIN || 'irinochi';
const password = process.env.IRINOCHI_PASSWORD;
if (publicUrl && (!password?.trim() || !/^[\w.-]+$/.test(login))) throw new Error('Configure IRINOCHI_LOGIN and IRINOCHI_PASSWORD for the HTTPS cabinet.');
const digest = (value) => createHash('sha256').update(value).digest();
const credentials = publicUrl ? digest(`${login}:${password}`) : null;

const folder = process.env.IRINOCHI_DATA_DIR ? resolve(process.env.IRINOCHI_DATA_DIR) : join(import.meta.dirname, 'data');
mkdirSync(folder, { recursive: true });
const db = new DatabaseSync(join(folder, 'content.sqlite'));
db.exec(`
  PRAGMA busy_timeout = 3000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, audience TEXT NOT NULL,
    tone TEXT NOT NULL, facts TEXT NOT NULL, link TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS materials (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL, source_url TEXT NOT NULL, context TEXT NOT NULL, actions TEXT NOT NULL,
    result TEXT NOT NULL, updated_at TEXT NOT NULL, image_type TEXT, image_bytes BLOB
  );
  CREATE INDEX IF NOT EXISTS materials_project_date ON materials(project_id, updated_at DESC);
  CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), brief TEXT NOT NULL,
    channels TEXT NOT NULL, project_snapshot TEXT NOT NULL, mode TEXT NOT NULL,
    status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS plan_covers (
    batch_id TEXT PRIMARY KEY REFERENCES batches(id) ON DELETE CASCADE, type TEXT NOT NULL, bytes BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id), position INTEGER NOT NULL,
    title TEXT NOT NULL, duplicate TEXT NOT NULL DEFAULT '', content TEXT, revision INTEGER NOT NULL DEFAULT 0,
    UNIQUE(batch_id, position)
  );
  CREATE INDEX IF NOT EXISTS batches_project_date ON batches(project_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS post_schedule (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    channel TEXT NOT NULL, scheduled_local TEXT NOT NULL,
    PRIMARY KEY (post_id, channel)
  );
  CREATE INDEX IF NOT EXISTS post_schedule_date ON post_schedule(scheduled_local);
  CREATE TABLE IF NOT EXISTS manual_publications (
    post_id TEXT NOT NULL, channel TEXT NOT NULL, url TEXT NOT NULL, published_at TEXT NOT NULL,
    PRIMARY KEY (post_id, channel),
    FOREIGN KEY (post_id, channel) REFERENCES post_schedule(post_id, channel) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS provider_limits (provider TEXT PRIMARY KEY, retry_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS queue_lease (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL);
`);

transaction(() => {
  if (!db.prepare('PRAGMA table_info(projects)').all().some(({ name }) => name === 'time_zone')) {
    db.exec("ALTER TABLE projects ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'Europe/Moscow'");
  }
  const columns = new Set(db.prepare('PRAGMA table_info(batches)').all().map((column) => column.name));
  if (!columns.has('provider')) {
    db.exec("ALTER TABLE batches ADD COLUMN provider TEXT NOT NULL DEFAULT 'demo'");
    db.exec("UPDATE batches SET provider = 'openai' WHERE mode = 'ai'");
  }
  if (!columns.has('rate_retries')) db.exec('ALTER TABLE batches ADD COLUMN rate_retries INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('material_snapshot')) db.exec("ALTER TABLE batches ADD COLUMN material_snapshot TEXT NOT NULL DEFAULT ''");
  const postColumns = db.prepare('PRAGMA table_info(posts)').all();
  if (!postColumns.some(({ name }) => name === 'schedule_revision')) {
    db.exec('ALTER TABLE posts ADD COLUMN schedule_revision INTEGER NOT NULL DEFAULT 0');
  }
});

const now = () => new Date().toISOString();
const clients = clientAccounts(db, transaction);
const images = postImages(db);
const reviewText = editorialChecks(db,editorialReview);
const publisher = createPublisher(db, transaction, { secret: process.env.IRINOCHI_SOCIAL_KEY, image: images.get, publicOrigin: publicUrl?.origin });
const getProject = db.prepare('SELECT * FROM projects WHERE id = ?');
const materialFields = 'id, title, source_url AS sourceUrl, context, actions, result, updated_at AS updatedAt, image_bytes IS NOT NULL AS hasImage';
const listMaterials = db.prepare(`SELECT ${materialFields} FROM materials WHERE project_id = ? ORDER BY updated_at DESC, id`);
const getMaterial = db.prepare(`SELECT ${materialFields} FROM materials WHERE project_id = ? AND id = ?`);
const packageMaterial = db.prepare('SELECT title, source_url AS sourceUrl, context, actions, result, image_type AS type, image_bytes AS bytes FROM materials WHERE project_id = ? AND id = ?');
const materialImage = db.prepare('SELECT image_type AS type, image_bytes AS bytes FROM materials WHERE project_id = ? AND id = ? AND image_bytes IS NOT NULL');
const postsWithImage = 'SELECT p.*, EXISTS (SELECT 1 FROM post_images i WHERE i.post_id = p.id) AS has_image FROM posts p';
const listPosts = db.prepare(postsWithImage + ' WHERE batch_id = ? ORDER BY position');
const getPost = db.prepare(postsWithImage + ' WHERE id = ?');
const getBatch = db.prepare('SELECT * FROM batches WHERE id = ?');
const setStatus = db.prepare('UPDATE batches SET status = ?, error = ? WHERE id = ?');
const insertProject = db.prepare('INSERT INTO projects (id, name, city, audience, tone, facts, link, created_at, time_zone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
const insertPost = db.prepare('INSERT INTO posts (id, batch_id, position, title, duplicate) VALUES (?, ?, ?, ?, ?)');
const saveContent = db.prepare('UPDATE posts SET content = ?, revision = revision + 1 WHERE id = ? AND revision = ?');
const revisePost = db.prepare('UPDATE posts SET revision = revision + 1 WHERE id = ? AND revision = ?');
const listSchedule = db.prepare('SELECT channel, scheduled_local FROM post_schedule WHERE post_id = ? ORDER BY channel');
const clearSchedule = db.prepare('DELETE FROM post_schedule WHERE post_id = ? AND channel = ?');
const saveSchedule = db.prepare(`INSERT INTO post_schedule (post_id, channel, scheduled_local) VALUES (?, ?, ?)
  ON CONFLICT (post_id, channel) DO UPDATE SET scheduled_local = excluded.scheduled_local`);
const reviseSchedule = db.prepare('UPDATE posts SET schedule_revision = schedule_revision + 1 WHERE id = ? AND schedule_revision = ?');
const listManual = db.prepare('SELECT channel, url, published_at AS publishedAt FROM manual_publications WHERE post_id = ?');
const removeManual = db.prepare('DELETE FROM manual_publications WHERE post_id = ? AND channel = ?');
const saveManual = db.prepare(`INSERT INTO manual_publications (post_id, channel, url, published_at) VALUES (?, ?, ?, ?)
  ON CONFLICT (post_id, channel) DO UPDATE SET url = excluded.url`);
const listCalendar = db.prepare(`SELECT p.id AS postId, b.id AS batchId, p.title, s.channel, s.scheduled_local AS dateTime,
  j.state, j.url, j.error, j.notice, m.url AS manualUrl, m.published_at AS publishedAt
  FROM post_schedule s JOIN posts p ON p.id = s.post_id JOIN batches b ON b.id = p.batch_id
  LEFT JOIN publication_jobs j ON j.post_id = s.post_id AND j.channel = s.channel
  LEFT JOIN manual_publications m ON m.post_id = s.post_id AND m.channel = s.channel
  WHERE b.project_id = ? AND s.scheduled_local >= ? AND s.scheduled_local < ?
  ORDER BY s.scheduled_local, p.title, p.id, s.channel`);
const occupiedSlots = db.prepare(`SELECT s.scheduled_local FROM post_schedule s
  JOIN posts p ON p.id = s.post_id JOIN batches b ON b.id = p.batch_id
  WHERE b.project_id = ? AND s.channel = ? AND s.scheduled_local >= ?`);
const batchScheduleSlots = db.prepare(`SELECT s.post_id, s.channel FROM post_schedule s
  JOIN posts p ON p.id = s.post_id WHERE p.batch_id = ?`);
const resetRetries = db.prepare('UPDATE batches SET rate_retries = 0 WHERE id = ?');
const pendingBatch = db.prepare("SELECT * FROM batches WHERE provider != ? AND status IN ('queued','running') ORDER BY created_at, id LIMIT 1");
const interrupted = db.prepare("UPDATE batches SET status = 'queued' WHERE status = 'running' AND provider != ?");
const readLease = db.prepare('SELECT owner, expires_at FROM queue_lease WHERE id = 1');
const acquireLease = db.prepare(`INSERT INTO queue_lease (id, owner, expires_at) VALUES (1, ?, ?)
  ON CONFLICT (id) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at WHERE queue_lease.expires_at <= ?`);
const renewLease = db.prepare('UPDATE queue_lease SET expires_at = ? WHERE id = 1 AND owner = ? AND expires_at > ?');
const releaseLease = db.prepare('DELETE FROM queue_lease WHERE id = 1 AND owner = ?');
const readLimit = db.prepare('SELECT retry_at FROM provider_limits WHERE provider = ?');
const writeLimit = db.prepare(`INSERT INTO provider_limits (provider, retry_at) VALUES (?, ?)
  ON CONFLICT (provider) DO UPDATE SET retry_at = MAX(provider_limits.retry_at, excluded.retry_at)`);

transaction(() => {
  if (!db.prepare('SELECT 1 FROM projects LIMIT 1').get()) {
    insertProject.run(randomUUID(), 'Амплитуда', '', '', 'Понятно и по делу', '', 'https://ampseo.ru/', now(), publicationTimeZone);
  }
});

function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const tariffs = materialTariffs(db, transaction, RequestError);
const contentBudget = createContentBudget(db, transaction, RequestError);
const pilotFile = process.env.IRINOCHI_QWEN_CONFIG || join(import.meta.dirname, '.qwen-pilot.json');
// «ИИ и ключи»: ключ Z.AI и модели из БД (app_settings), env — запасной вариант.
const aiUsage = createAiUsage(db);
const aiSettings = createAiSettings({ db, key: loadKey(folder), RequestError, usage: aiUsage });
refreshProvider();
const envImageLimit = Number(process.env.IRINOCHI_IMAGE_MONTHLY_LIMIT ?? 30);
if (!Number.isInteger(envImageLimit) || envImageLimit < 0 || envImageLimit > 10000) throw new Error('IRINOCHI_IMAGE_MONTHLY_LIMIT must be an integer between 0 and 10000');
const zaiImages = createZaiImages(db, RequestError, {
  // Явная настройка в кабинете главнее; без неё — как раньше, IRINOCHI_IMAGE_PROVIDER=zai.
  enabled: () => { const ai = aiConfig(); return Boolean(ai.apiKey) && (ai.images.explicit ? ai.images.enabled : process.env.IRINOCHI_IMAGE_PROVIDER === 'zai'); },
  defaultLimit: () => aiConfig().images.monthlyLimit,
  debitImage: projectId => contentBudget.debitImage(projectId),
  rejectImage: callId => contentBudget.rejectImage(callId),
  generate: prompt => generateZaiImage(aiConfig().apiKey, prompt),
});
// После zaiImages: SEO-модуль использует его таблицы месячного лимита картинок (image_limits/image_usage).
const seo = createSeo({ db, transaction, RequestError, readJson, json, dataDir: folder, usage: aiUsage, balance: () => aiSettings.view().balance, quota: () => aiSettings.quota() });
function projectImageGenerator(projectId) {
  if (projectId === pilot?.projectId) return pilot;
  if (zaiImages.enabled) return zaiImages;
  throw new RequestError(403, 'Для проекта не подключена генерация изображений.');
}
const pilot = createStudioQueue(db, existsSync(pilotFile) ? JSON.parse(readFileSync(pilotFile, 'utf8')) : null, transaction, RequestError, (task, result) => {
  const batch = getBatch.get(task.batch_id);
  if (task.kind === 'plan') {
    saveTopics(batch.id, result, projectHistory(batch.project_id, batch.id));
    setStatus.run('draft', '', batch.id);
  } else {
    if (!saveContent.run(JSON.stringify(result),task.post_id,task.revision).changes) throw new RequestError(409,'Публикация уже изменилась.');
    if (!db.prepare('SELECT 1 FROM posts WHERE batch_id=? AND content IS NULL LIMIT 1').get(batch.id)) setStatus.run('ready','',batch.id);
  }
});

function saveTopics(id, titles, history) {
  const cover = db.prepare('SELECT type, bytes FROM plan_covers WHERE batch_id=?').get(id);
  markTopics(titles, history).forEach((topic, position) => {
    const postId = randomUUID();
    insertPost.run(postId, id, position, topic.title, topic.duplicate);
    if (position === 0 && cover) images.save(postId, cover.type, cover.bytes);
  });
  if (cover) db.prepare('DELETE FROM plan_covers WHERE batch_id=?').run(id);
}

function pilotBatch(batch) {
  return batch.provider === pilotProvider && batch.project_id === pilot?.projectId;
}

function required(row) {
  if (!row) throw new RequestError(404, 'Запись не найдена. Обновите страницу.');
  return row;
}

function clean(value, max, title) {
  if (value === undefined || value === null) return ''; // необязательное поле не передано
  if (typeof value !== 'string') throw new RequestError(400, `Поле «${title}» должно быть текстом.`);
  if (value.length > max) throw new RequestError(400, `Поле «${title}» должно содержать до ${max} символов.`);
  return value.trim();
}

function projectInput(data) {
  const name = clean(data.name, 100, 'Название');
  if (!name) throw new RequestError(400, 'Введите название проекта.');
  const city = clean(data.city, 100, 'Город');
  const audience = clean(data.audience, 1000, 'Аудитория');
  const tone = clean(data.tone, 1000, 'Стиль');
  const facts = clean(data.facts, 5000, 'Услуги и факты');
  const link = clean(data.link, 500, 'Сайт');
  if (link) {
    const parsed = URL.parse(link);
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) throw new RequestError(400, 'Укажите ссылку на сайт с https:// или http://.');
  }
  return [name, city, audience, tone, facts, link];
}

function projectTimeZone(value, fallback = publicationTimeZone) {
  if (value === undefined) return fallback;
  const timeZone = clean(value, 64, 'Часовой пояс');
  if (!validTimeZone(timeZone)) throw new RequestError(400, 'Выберите часовой пояс из списка.');
  return timeZone;
}

function assertScheduleZone(requested, timeZone) {
  if ((requested ?? publicationTimeZone) !== timeZone) {
    throw new RequestError(409, 'Часовой пояс проекта изменился. Откройте расписание заново.');
  }
}

function projectHistory(projectId, batchId = '') {
  return db.prepare(`SELECT p.title FROM posts p JOIN batches b ON b.id = p.batch_id
    WHERE b.project_id = ? AND b.id != ? AND b.status != 'draft' ORDER BY b.created_at DESC, p.position LIMIT 300`).all(projectId, batchId).map((post) => post.title);
}

function postView(post) {
  const { schedule_revision, has_image, ...fields } = post;
  return { ...fields, content: post.content ? JSON.parse(post.content) : null, ...(has_image ? { hasImage: true } : {}) };
}

function batchView(batch) {
  const { project_snapshot, material_snapshot, rate_retries, ...summary } = batch;
  const source = material_snapshot ? JSON.parse(material_snapshot) : null;
  return { ...summary, channels: JSON.parse(summary.channels), retryAt: batch.status === 'queued' ? activeLimit(batch.provider) : 0,
    ...(source && { material: { title: source.title, sourceUrl: source.sourceUrl } }) };
}

function detail(batch) {
  return { ...batchView(batch), posts: listPosts.all(batch.id).map(postView) };
}

const runningPost = new Set();
let processing = false;
let wakeup;
const worker = randomUUID();
const leaseDuration = 12_000;
class LeaseExpired extends Error {}

function activeLimit(id = provider) {
  if (id !== 'groq') return 0;
  const deadline = readLimit.get(id)?.retry_at || 0;
  return deadline > Date.now() ? deadline : 0;
}

async function withProvider(call) {
  const retryAt = activeLimit();
  if (retryAt) throw new ProviderRateLimit(retryAt);
  try { return await call(); }
  catch (error) {
    if (error instanceof ProviderRateLimit) writeLimit.run(provider, error.retryAt);
    throw error;
  }
}

function touchLease() {
  const time = Date.now();
  return renewLease.run(time + leaseDuration, worker, time).changes === 1;
}

function whileHoldingLease(action) {
  return transaction(() => {
    if (!touchLease()) throw new LeaseExpired();
    return action();
  });
}

function scheduleQueue(time = Date.now()) {
  if (wakeup) return;
  wakeup = setTimeout(() => {
    wakeup = null;
    processQueue().catch(console.error);
  }, Math.max(0, time - Date.now()));
}

async function processQueue() {
  if (processing) return;
  const job = pendingBatch.get(pilotProvider);
  if (!job) return;
  const time = Date.now();
  const pause = job.provider === provider && activeLimit();
  if (pause) return scheduleQueue(pause);
  const acquired = transaction(() => {
    if (!acquireLease.run(worker, time + leaseDuration, time).changes) return false;
    interrupted.run(pilotProvider);
    return true;
  });
  if (!acquired) return scheduleQueue(Math.min(time + 3000, readLease.get()?.expires_at || time));
  processing = true;
  const heartbeat = setInterval(() => {
    try { touchLease(); } catch (error) { console.error(error.message); }
  }, 3000);
  try {
    while (true) {
      refreshProvider();
      const batch = db.prepare("SELECT * FROM batches WHERE status = 'queued' AND provider != ? ORDER BY created_at, id LIMIT 1").get(pilotProvider);
      if (!batch) break;
      if (batch.provider !== provider) {
        whileHoldingLease(() => setStatus.run('failed', 'Верните режим, в котором запущен этот пакет, и повторите генерацию.', batch.id));
        continue;
      }
      if (activeLimit()) break;
      whileHoldingLease(() => setStatus.run('running', '', batch.id));
      try {
        const pending = listPosts.all(batch.id).filter((post) => !post.content);
        const project = JSON.parse(batch.project_snapshot);
        const selectedChannels = JSON.parse(batch.channels);
        const oneAtATime = provider === 'ollama' || (provider === 'groq' && JSON.stringify(project).length + batch.brief.length > 3700);
        const groupSize = oneAtATime || selectedChannels.includes('article') ? 1 : 3;
        for (let offset = 0; offset < pending.length; offset += groupSize) {
          const group = pending.slice(offset, offset + groupSize);
          const written = await contentBudget.run(batch.project_id, () => withProvider(() => writePosts(project, batch.brief, group, selectedChannels)));
          whileHoldingLease(() => {
            group.forEach((post, i) => saveContent.run(JSON.stringify(written[i]), post.id, post.revision));
            resetRetries.run(batch.id);
          });
        }
        whileHoldingLease(() => setStatus.run('ready', '', batch.id));
      } catch (error) {
        if (error instanceof LeaseExpired) break;
        if (error instanceof ProviderRateLimit) {
          whileHoldingLease(() => {
            const retries = getBatch.get(batch.id).rate_retries + 1;
            db.prepare('UPDATE batches SET rate_retries = ? WHERE id = ?').run(retries, batch.id);
            if (retries < 4) setStatus.run('queued', '', batch.id);
            else setStatus.run('failed', 'Groq несколько раз вернул ограничение. Проверьте квоту и повторите генерацию позже.', batch.id);
          });
          break;
        }
        whileHoldingLease(() => setStatus.run('failed', error.message, batch.id));
      }
    }
  } catch (error) {
    if (!(error instanceof LeaseExpired)) throw error;
  } finally {
    clearInterval(heartbeat);
    releaseLease.run(worker);
    processing = false;
    if (pendingBatch.get(pilotProvider)) scheduleQueue(activeLimit() || Date.now());
  }
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new RequestError(415, 'Ожидается запрос в формате JSON.');
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 100_000) throw new RequestError(413, 'Данные слишком велики. Сократите запрос.');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error();
    return data;
  } catch {
    throw new RequestError(400, 'Не удалось прочитать данные формы.');
  }
}

function validateTopics(input, minimum = 1) {
  if (!Array.isArray(input) || input.length < minimum || input.length > 30) throw new RequestError(400, 'Укажите не более 30 тем.');
  const topics = input.map((title) => clean(title, 180, 'Тема'));
  if (topics.some((title) => !title)) throw new RequestError(400, 'Заполните все строки с темами.');
  return topics;
}

function planChannels(input) {
  if (!Array.isArray(input) || !input.length || input.some((item) => !Object.hasOwn(channels, item))) {
    throw new RequestError(400, 'Выберите формат статьи или площадку для постов.');
  }
  if (input.includes('article') && new Set(input).size > 1) throw new RequestError(400, 'Соберите статьи отдельным пакетом.');
  return [...new Set(input)];
}

function adminOnly(actor) {
  if (actor.role !== 'admin') throw new RequestError(403, 'Это действие доступно администратору.');
}

function requireClient(token) {
  const client = clients.session(token);
  if (!client) throw new RequestError(401, 'Войдите в клиентский кабинет.');
  return client;
}

function assertProjectAccess(actor, id) {
  if (actor.role === 'client') {
    const client = requireClient(actor.token);
    required(clients.canUseProject(client.id, id));
  }
}

function accessibleProject(actor, id) {
  assertProjectAccess(actor, id);
  return required(getProject.get(id));
}

function savePostRevision(actor, batch, post, content, revision) {
  return transaction(() => {
    assertProjectAccess(actor, batch.project_id);
    const current = required(getPost.get(post.id));
    const jobs = publisher.publications(post.id);
    if (jobs.telegram?.state === 'queued' && !telegramFits(content.telegram, Boolean(current.has_image))) {
      throw new RequestError(400, current.has_image ? 'Сократите подпись к изображению Telegram до 1024 символов.' : 'Сократите текст Telegram до 4096 символов.');
    }
    if (['processing', 'sending'].includes(jobs.instagram?.state) && content.instagram !== JSON.parse(current.content)?.instagram) {
      throw new RequestError(409, 'Instagram уже обрабатывает пост. Попробуйте позднее.');
    }
    if (jobs.instagram?.state === 'queued') assertAutomaticContent({ ...current, content: JSON.stringify(content) }, 'instagram');
    if (jobs.dzen?.state === 'queued') assertAutomaticContent({ ...current, content: JSON.stringify(content) }, 'dzen');
    if (!saveContent.run(JSON.stringify(content), post.id, revision ?? -1).changes) {
      throw new RequestError(409, 'Текст уже изменился. Откройте публикацию заново.');
    }
    return postView(getPost.get(post.id));
  });
}

function sendImage(req, res, entry) {
  res.writeHead(200, { 'Content-Type': entry.type, 'Content-Length': entry.bytes.length,
    'Content-Disposition': `inline; filename="post.${entry.type === 'image/png' ? 'png' : 'jpg'}"` });
  return res.end(req.method === 'HEAD' ? undefined : entry.bytes);
}

async function readImage(req) {
  const type = req.headers['content-type'];
  if (!imageTypes.includes(type)) throw new RequestError(415, 'Загрузите картинку в формате JPG или PNG.');
  if (Number(req.headers['content-length']) > imageLimit) throw new RequestError(413, 'Изображение должно быть не больше 4 МБ.');
  const parts = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > imageLimit) throw new RequestError(413, 'Изображение должно быть не больше 4 МБ.');
    parts.push(part);
  }
  const bytes = Buffer.concat(parts, size);
  const info = imageInfo(bytes, type);
  if (!info) throw new RequestError(415, 'Не удалось прочитать JPG или PNG.');
  if (!info.supported) throw new RequestError(400, 'Изображение слишком большое или слишком вытянутое.');
  return { type, bytes };
}

async function postImage(req, res, actor, post, batch, url) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return sendImage(req, res, required(images.get(post.id)));
  }
  if (!['PUT', 'DELETE'].includes(req.method)) throw new RequestError(404, 'Страница не найдена.');
  const version = url.searchParams.get('revision');
  if (!/^\d{1,15}$/.test(version || '')) throw new RequestError(400, 'Откройте публикацию заново.');
  const candidate = req.method === 'PUT' && url.searchParams.get('candidate');
  const generator = candidate && projectImageGenerator(batch.project_id);
  const upload = req.method === 'PUT' && !candidate ? await readImage(req) : null;
  const updated = transaction(() => {
    assertProjectAccess(actor, batch.project_id);
    const current = required(getPost.get(post.id));
    const { type, bytes: image } = (candidate ? generator.imageBytes(current,candidate) : upload) || {};
    const jobs = publisher.publications(post.id);
    if (Object.values(jobs).some(({ state }) => state === 'sending' || state === 'processing')) throw new RequestError(409, 'Пост отправляется. Попробуйте через минуту.');
    if (!revisePost.run(post.id, Number(version)).changes) throw new RequestError(409, 'Публикация уже изменилась. Откройте её заново.');
    if (image && jobs.telegram?.state === 'queued' && !telegramFits(JSON.parse(current.content).telegram, true)) {
      throw new RequestError(400, 'Перед добавлением картинки сократите подпись к изображению Telegram до 1024 символов.');
    }
    if (image && jobs.dzen?.state === 'queued' && !telegramFits(dzenRelayText(current.title, JSON.parse(current.content).dzen), true)) {
      throw new RequestError(400, 'Перед добавлением картинки сократите заголовок и текст Дзена вместе до 1024 символов.');
    }
    if (jobs.instagram?.state === 'queued') {
      const issue = instagramContentIssue(JSON.parse(current.content).instagram, image ? { type, bytes: image } : null);
      if (issue) throw new RequestError(400, issue + ' Чтобы убрать фото, сначала отключите автоотправку.');
    }
    if (image) images.save(post.id, type, image);
    else images.remove(post.id);
    if (candidate) generator.discardImage(candidate);
    return postView(getPost.get(post.id));
  });
  return json(res, updated);
}

function materialInput(input) {
  const title = clean(input.title, 120, 'Название');
  const sourceUrl = clean(input.sourceUrl ?? '', 350, 'Ссылка на источник');
  const context = clean(input.context, 470, 'Ситуация');
  const actions = clean(input.actions, 470, 'Что сделали');
  const result = clean(input.result, 470, 'Результат');
  if (!title || !context || !actions || !result) throw new RequestError(400, 'Введите название, ситуацию, действия и результат.');
  if (sourceUrl) {
    const parsed = URL.parse(sourceUrl);
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new RequestError(400, 'Укажите ссылку на источник с https:// или http://.');
    }
  }
  return [title, sourceUrl, context, actions, result];
}

async function buildPlan(actor, project, brief, supplied, count, selectedChannels, material = null, cover = null) {
  const { id: projectId, created_at, time_zone, ...settings } = project;
  const history = projectHistory(projectId);
  const onStudio = projectId === pilot?.projectId;
  if (!onStudio && mode !== 'ai') throw new RequestError(503, 'ИИ не подключён: добавьте ключ Z.AI в разделе «ИИ и ключи».');
  if (material) settings.material = material;
  const requestPlan = onStudio && supplied.length < count;
  let titles = supplied;
  try {
    const plan = () => contentBudget.run(projectId, () => createPlan(settings, brief, supplied, count, history));
    if (!onStudio) titles = supplied.length === count ? await plan() : await withProvider(plan);
  } catch (error) {
    throw error instanceof RequestError || error instanceof ProviderRateLimit ? error : new RequestError(502, error.message);
  }
  const id = randomUUID();
  transaction(() => {
    assertProjectAccess(actor, projectId);
    db.prepare('INSERT INTO batches (id, project_id, brief, channels, project_snapshot, mode, provider, status, created_at, material_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, brief, JSON.stringify(selectedChannels), JSON.stringify(settings), 'ai', onStudio ? pilotProvider : provider, requestPlan ? 'planning' : 'draft', now(), material ? JSON.stringify(material) : '');
    if (cover) db.prepare('INSERT INTO plan_covers VALUES (?,?,?)').run(id,cover.type,cover.bytes);
    if (requestPlan) pilot.enqueue(id, 'plan', {project:settings, brief, supplied, count, history:history.slice(0,20)});
    else saveTopics(id, titles, history);
  });
  return detail(getBatch.get(id));
}

async function materialsApi(req, res, actor, [, projectId, id, action]) {
  const { method } = req;
  const project = accessibleProject(actor, projectId);
  if (method === 'GET' && !id) return json(res, listMaterials.all(projectId));
  if (action === 'image' && ['GET', 'HEAD'].includes(method)) {
    return sendImage(req, res, required(materialImage.get(projectId, id)));
  }
  if (method === 'POST' && action === 'package') {
    const selectedChannels = planChannels((await readJson(req)).channels);
    const { type, bytes, ...material } = required(packageMaterial.get(projectId, id));
    const cover = bytes ? {type, bytes} : null;
    const batch = await buildPlan(actor, project, material.title, [], 5, selectedChannels, material, cover);
    return json(res, batch, 201);
  }
  if (action === 'image' && ['PUT', 'DELETE'].includes(method)) {
    required(getMaterial.get(projectId, id));
    const image = method === 'PUT' ? await readImage(req) : null;
    const updated = transaction(() => {
      assertProjectAccess(actor, projectId);
      required(getMaterial.get(projectId, id));
      db.prepare('UPDATE materials SET image_type = ?, image_bytes = ?, updated_at = ? WHERE project_id = ? AND id = ?')
        .run(image?.type ?? null, image?.bytes ?? null, now(), projectId, id);
      return getMaterial.get(projectId, id);
    });
    return json(res, updated);
  }
  if (method === 'DELETE' && id && !action) {
    if (!db.prepare('DELETE FROM materials WHERE project_id = ? AND id = ?').run(projectId, id).changes) required(null);
    return json(res, { ok: true });
  }
  if (!action && ((method === 'POST' && !id) || (method === 'PUT' && id))) {
    const data = materialInput(await readJson(req));
    const saved = transaction(() => {
      assertProjectAccess(actor, projectId);
      if (id) {
        required(getMaterial.get(projectId, id));
        db.prepare(`UPDATE materials SET title = ?, source_url = ?, context = ?, actions = ?, result = ?, updated_at = ?
          WHERE project_id = ? AND id = ?`).run(...data, now(), projectId, id);
        return getMaterial.get(projectId, id);
      }
      const freshId = randomUUID();
      db.prepare(`INSERT INTO materials (title, source_url, context, actions, result, updated_at, project_id, id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...data, now(), projectId, freshId);
      return getMaterial.get(projectId, freshId);
    });
    return json(res, saved, id ? 200 : 201);
  }
  throw new RequestError(404, 'Страница не найдена.');
}

const calendarMonthPattern = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const scheduledDatePattern = /^(?!0000)\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;

function scheduledDates(value, selectedChannels) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestError(400, 'Укажите расписание для площадок.');
  }
  return Object.entries(value).map(([channel, dateTime]) => {
    if (!selectedChannels.includes(channel)) throw new RequestError(400, 'Этой площадки нет в пакете.');
    // Validate the wall time independently of the time zone of the Node process.
    const date = typeof dateTime === 'string' && scheduledDatePattern.test(dateTime) ? new Date(`${dateTime}:00Z`) : null;
    if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 16) !== dateTime) {
      throw new RequestError(400, 'Укажите существующие дату и время.');
    }
    return [channel, dateTime];
  });
}

function assertAutomaticContent(post, channel) {
  if (channel === 'telegram' && !telegramFits(JSON.parse(post.content)?.telegram, Boolean(post.has_image))) {
    throw new RequestError(400, post.has_image ? 'Сократите подпись к изображению Telegram до 1024 символов.' : 'Сократите текст Telegram до 4096 символов.');
  }
  if (channel === 'instagram') {
    const issue = instagramContentIssue(JSON.parse(post.content)?.instagram, images.get(post.id));
    if (issue) throw new RequestError(400, issue);
  }
  if (channel === 'dzen' && !telegramFits(dzenRelayText(post.title, JSON.parse(post.content)?.dzen), Boolean(post.has_image))) {
    throw new RequestError(400, `Сократите заголовок и текст Дзена вместе до ${post.has_image ? 1024 : 4096} символов.`);
  }
}

function scheduleRules(input, selectedChannels) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length ||
      Object.keys(input).some((channel) => !selectedChannels.includes(channel))) {
    throw new RequestError(400, 'Выберите хотя бы одну площадку из пакета.');
  }
  return selectedChannels.filter((channel) => Object.hasOwn(input, channel)).map((channel) => {
    const rule = input[channel];
    if (!rule || typeof rule !== 'object' || typeof rule.automatic !== 'boolean') {
      throw new RequestError(400, `Проверьте настройки для «${channels[channel]}».`);
    }
    const { startDate, time, weekdays, automatic } = rule;
    if (typeof startDate !== 'string' || typeof time !== 'string') {
      throw new RequestError(400, `Укажите дату начала и время для «${channels[channel]}».`);
    }
    if (!Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7 ||
        weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
      throw new RequestError(400, `Выберите дни недели для «${channels[channel]}».`);
    }
    scheduledDates({ [channel]: `${startDate}T${time}` }, [channel]);
    if (automatic && !automaticChannels.includes(channel)) {
      throw new RequestError(400, `Для «${channels[channel]}» выберите ручную публикацию.`);
    }
    return { channel, startDate, time, weekdays: new Set(weekdays), automatic };
  });
}

function previewBatchSchedule(batch, rules, timeZone) {
  if (batch.status !== 'ready') throw new RequestError(409, 'Дождитесь готовности всех постов пакета.');
  const moment = Date.now();
  const currentTime = publicationMinute(moment);
  const today = wallMinute(moment, timeZone).slice(0, 10);
  const posts = listPosts.all(batch.id);
  const alreadyPlanned = new Set(batchScheduleSlots.all(batch.id).map(({ post_id, channel }) => `${post_id}/${channel}`));
  const settings = publisher.settings(batch.project_id);
  const entries = [];
  const existing = {};
  const destinations = {};
  for (const { channel, startDate, time, weekdays, automatic } of rules) {
    const unscheduled = posts.filter((post) => !alreadyPlanned.has(`${post.id}/${channel}`));
    existing[channel] = posts.length - unscheduled.length;
    if (!unscheduled.length) continue;
    if (automatic) {
      const target = settings.enabled && settings.connections[channel]?.target;
      if (!target) throw new RequestError(400, `Сначала подключите «${channels[channel]}» в настройках проекта.`);
      destinations[channel] = target;
      for (const post of unscheduled) assertAutomaticContent(post, channel);
    }
    const occupied = new Set(occupiedSlots.all(batch.project_id, channel, currentTime).map(({ scheduled_local }) => scheduled_local));
    const cursor = new Date(`${startDate > today ? startDate : today}T00:00:00Z`);
    for (const post of unscheduled) {
      let slot, storedDate;
      while (!slot) {
        if (cursor.getUTCFullYear() > 9999) throw new RequestError(400, 'Выберите более раннюю дату начала для этого пакета.');
        const dateTime = `${cursor.toISOString().slice(0, 10)}T${time}`;
        if (weekdays.has(cursor.getUTCDay() || 7)) {
          const candidate = convertWallMinute(dateTime, timeZone, publicationTimeZone);
          if (candidate && candidate > currentTime && !occupied.has(candidate)) {
            slot = dateTime;
            storedDate = candidate;
            occupied.add(candidate);
          }
        }
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
      entries.push({ postId: post.id, title: post.title, channel, dateTime: slot, storedDate, automatic });
    }
  }
  const token = digest(JSON.stringify({ batch: batch.id, timeZone, entries, existing, destinations })).toString('hex');
  return { entries, existing, token, timeZone };
}

function batchScheduleView(plan) {
  return { ...plan, entries: plan.entries.map(({ storedDate, ...entry }) => entry) };
}

async function batchSchedule(req, res, actor, batch, action) {
  if (action === 'schedule' && req.method === 'GET') {
    const { time_zone: timeZone } = required(getProject.get(batch.project_id));
    return json(res, { ...publisher.settings(batch.project_id), automaticChannels, timeZone });
  }
  const previewOnly = action === 'schedule/preview' && req.method === 'POST';
  if (!previewOnly && (action !== 'schedule' || req.method !== 'PUT')) throw new RequestError(404, 'Страница не найдена.');
  const { rules: input, token, timeZone: requestedZone } = await readJson(req);
  const rules = scheduleRules(input, JSON.parse(batch.channels));
  const prepare = () => {
    assertProjectAccess(actor, batch.project_id);
    const { time_zone: timeZone } = required(getProject.get(batch.project_id));
    assertScheduleZone(requestedZone, timeZone);
    return previewBatchSchedule(required(getBatch.get(batch.id)), rules, timeZone);
  };
  if (previewOnly) return json(res, batchScheduleView(prepare()));
  const applied = transaction(() => {
    const preview = prepare();
    if (token !== preview.token) throw new RequestError(409, 'Расписание изменилось. Обновите предпросмотр перед сохранением.');
    const edited = new Set();
    for (const entry of preview.entries) {
      saveSchedule.run(entry.postId, entry.channel, entry.storedDate);
      if (entry.automatic) publisher.queue(entry.postId, entry.channel, batch.project_id);
      edited.add(entry.postId);
    }
    for (const id of edited) reviseSchedule.run(id, getPost.get(id).schedule_revision);
    return preview;
  });
  return json(res, batchScheduleView(applied));
}

const postLinkHosts = {
  instagram: ['instagram.com', 'www.instagram.com'],
  telegram: ['t.me', 'telegram.me'],
  vk: ['vk.com', 'www.vk.com', 'm.vk.com', 'vk.ru', 'www.vk.ru', 'm.vk.ru'],
  dzen: ['dzen.ru', 'www.dzen.ru', 'zen.yandex.ru'],
};

function manualLinks(input, selectedChannels) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RequestError(400, 'Проверьте отметки о публикации.');
  }
  return new Map(Object.entries(input).map(([channel, value]) => {
    if (!selectedChannels.includes(channel)) throw new RequestError(400, 'Этой площадки нет в пакете.');
    const link = clean(value, 1000, 'Ссылка на публикацию');
    if (!link) return [channel, ''];
    const url = URL.parse(link);
    if (url?.protocol !== 'https:' || url.port || url.username || url.password || (channel !== 'article' && !postLinkHosts[channel]?.includes(url.hostname))) {
      throw new RequestError(400, `Вставьте ссылку на публикацию в ${channels[channel]} или оставьте поле пустым.`);
    }
    return [channel, url.href];
  }));
}

function scheduleView(post, batch, selectedChannels) {
  const { time_zone: timeZone } = required(getProject.get(batch.project_id));
  return {
    postId: post.id, title: post.title, channels: selectedChannels, timeZone,
    revision: post.schedule_revision,
    hasImage: Boolean(post.has_image),
    dates: Object.fromEntries(listSchedule.all(post.id).map(({ channel, scheduled_local }) =>
      [channel, convertWallMinute(scheduled_local, publicationTimeZone, timeZone)])),
    publications: publisher.publications(post.id),
    manualPublications: Object.fromEntries(listManual.all(post.id).map(({ channel, ...record }) => [channel, record])),
    settings: publisher.settings(batch.project_id),
  };
}

async function postSchedule(req, res, actor, post, batch, selectedChannels) {
  if (req.method === 'GET') return json(res, scheduleView(post, batch, selectedChannels));
  if (req.method !== 'PUT' && req.method !== 'POST') throw new RequestError(404, 'Страница не найдена.');
  const data = await readJson(req);
  if (req.method === 'POST') {
    if (!selectedChannels.includes(data.channel) || typeof data.published !== 'boolean') {
      throw new RequestError(400, 'Выберите площадку и подтвердите результат.');
    }
    const confirmedLink = data.channel === 'dzen' && data.published ?
      manualLinks({ dzen: data.url ?? '' }, selectedChannels).get('dzen') : '';
    const updated = transaction(() => {
      assertProjectAccess(actor, batch.project_id);
      publisher.resolve(post.id, data.channel, data.published, confirmedLink);
      const current = getPost.get(post.id);
      reviseSchedule.run(current.id, current.schedule_revision);
      return scheduleView(getPost.get(post.id), batch, selectedChannels);
    });
    return json(res, updated);
  }
  if (!Number.isSafeInteger(data.revision) || data.revision < 0) throw new RequestError(400, 'Откройте расписание заново.');
  const dates = new Map(scheduledDates(data.dates, selectedChannels));
  const automatic = data.automatic;
  if (automatic !== undefined && (!Array.isArray(automatic) || automatic.some((channel) => !dates.has(channel)))) {
    throw new RequestError(400, 'Назначьте дату каждой автоматической публикации.');
  }
  if (automatic?.some((channel) => !automaticChannels.includes(channel))) {
    throw new RequestError(400, 'Для этой площадки доступно только расписание ручной публикации.');
  }
  const manual = data.manual === undefined ? null : manualLinks(data.manual, selectedChannels);
  const saved = transaction(() => {
    assertProjectAccess(actor, batch.project_id);
    const { time_zone: timeZone } = required(getProject.get(batch.project_id));
    assertScheduleZone(data.timeZone, timeZone);
    if (!reviseSchedule.run(post.id, data.revision).changes) {
      throw new RequestError(409, 'Расписание уже изменилось. Откройте его заново.');
    }
    const previous = new Map(listSchedule.all(post.id).map(({ channel, scheduled_local }) => [channel, scheduled_local]));
    const previousMarks = new Map(listManual.all(post.id).map((record) => [record.channel, record]));
    const marks = manual ?? new Map([...previousMarks].map(([channel, { url }]) => [channel, url]));
    const jobs = publisher.publications(post.id);
    const markedAt = now();
    for (const channel of selectedChannels) {
      const oldDate = previous.get(channel);
      const marked = marks.has(channel);
      const previousMark = previousMarks.get(channel);
      const requested = dates.get(channel);
      // An unchanged local time in a repeated hour must keep its original instant.
      const displayed = oldDate && convertWallMinute(oldDate, publicationTimeZone, timeZone);
      const stored = !requested ? undefined : displayed === requested ? oldDate : convertWallMinute(requested, timeZone, publicationTimeZone);
      if (requested && !stored) throw new RequestError(400, `Время для «${channels[channel]}» недоступно в выбранном часовом поясе. Выберите другое.`);
      const date = stored ?? (marked ? oldDate ?? publicationMinute(Date.parse(markedAt)) : undefined);
      const job = jobs[channel];
      const auto = automatic === undefined ? Boolean(job && date) : automatic.includes(channel);
      if (marked) {
        if (job || auto) throw new RequestError(409, 'Перед ручной отметкой отключите и сохраните автоотправку.');
        if (previousMark && date !== oldDate) throw new RequestError(409, 'Чтобы перенести дату, сначала снимите отметку о публикации.');
        if (oldDate !== date) saveSchedule.run(post.id, channel, date);
        const link = marks.get(channel);
        if (!previousMark || previousMark.url !== link) saveManual.run(post.id, channel, link, markedAt);
        continue;
      }
      if (previousMark) removeManual.run(post.id, channel);
      if (oldDate === date && Boolean(job) === auto) continue;
      if (job) publisher.cancel(post.id, channel);
      if (!date) {
        clearSchedule.run(post.id, channel);
        continue;
      }
      saveSchedule.run(post.id, channel, date);
      if (auto) {
        if (date <= publicationMinute()) throw new RequestError(400, 'Назначьте автоматическую публикацию на будущее время.');
        assertAutomaticContent(getPost.get(post.id), channel);
        publisher.queue(post.id, channel, batch.project_id);
      }
    }
    return scheduleView(getPost.get(post.id), batch, selectedChannels);
  });
  return json(res, saved);
}

const clientLoginPattern = /^[a-z0-9][a-z0-9_.-]{2,39}$/;

function clientDetails(data) {
  const name = clean(data.name, 100, 'Имя клиента');
  if (!name) throw new RequestError(400, 'Введите имя клиента.');
  if (!Array.isArray(data.projectIds) || data.projectIds.length > 500 ||
      data.projectIds.some((id) => typeof id !== 'string' || !getProject.get(id))) {
    throw new RequestError(400, 'Выберите проекты из списка.');
  }
  return { name, projectIds: [...new Set(data.projectIds)] };
}

async function adminClientApi(req, res, path) {
  const { method } = req;
  if (path === '/api/clients') {
    if (method === 'GET') return json(res, clients.list());
    if (method === 'POST') {
      const data = await readJson(req);
      const username = clean(data.login, 40, 'Логин').toLowerCase();
      if (!clientLoginPattern.test(username)) throw new RequestError(400, 'Логин должен содержать от 3 до 40 латинских букв, цифр или знаков . _ - и начинаться с буквы или цифры.');
      const { name, projectIds } = clientDetails(data);
      if (!projectIds.length) throw new RequestError(400, 'Назначьте клиенту хотя бы один проект.');
      const issued = username === login.toLowerCase() ? null : clients.create(username, name, projectIds);
      if (!issued) throw new RequestError(409, 'Этот логин уже занят.');
      return json(res, issued, 201);
    }
  }
  const match = /^\/api\/clients\/([a-f0-9-]+)(\/reset)?$/.exec(path);
  if (match) {
    const client = required(clients.get(match[1]));
    if (method === 'PUT' && !match[2]) {
      const data = await readJson(req);
      const { name, projectIds } = clientDetails(data);
      if (typeof data.enabled !== 'boolean') throw new RequestError(400, 'Выберите статус доступа.');
      return json(res, clients.update(client.id, name, projectIds, data.enabled));
    }
    if (method === 'POST' && match[2]) return json(res, clients.reset(client.id));
  }
  throw new RequestError(404, 'Страница не найдена.');
}

async function api(req, res, path, url, actor) {
  refreshProvider(); // «ИИ и ключи» применяются без перезапуска
  const { method } = req;
  if (path.startsWith('/api/settings/')) {
    adminOnly(actor);
    return await aiSettings.handle(req, res, path, { readJson, json });
  }
  if (path.startsWith('/api/seo/')) {
    adminOnly(actor);
    return await seo.handle(req, res, path, url, actor);
  }
  const guide = /^\/api\/guides(?:\/(admin|client))?$/.exec(path);
  if (guide && method === 'GET') {
    if (guide[1] === 'admin') adminOnly(actor);
    const roles = guide[1] ? [guide[1]] : actor.role === 'admin' ? ['admin','client'] : ['client'];
    const guides = JSON.parse(readFileSync(join(import.meta.dirname,'guides.json'),'utf8'));
    return json(res,Object.fromEntries(roles.map(role => [role,guides[role]])));
  }
  if (path === '/api/clients' || path.startsWith('/api/clients/')) {
    adminOnly(actor);
    return await adminClientApi(req, res, path);
  }
  if (method === 'GET' && path === '/api/state') {
    const projects = actor.role === 'admin' ? db.prepare('SELECT * FROM projects ORDER BY created_at, id').all() : clients.projects(actor.id);
    const pilotProjectId = projects.find(p => p.id === pilot?.projectId)?.id;
    return json(res, { projects, mode, model, provider, providerName, pilotProjectId, zaiImagesEnabled: zaiImages.enabled, hosted: Boolean(publicUrl), role: actor.role, clientName: actor.name });
  }
  if (method === 'GET' && path === '/api/calendar') {
    const project = accessibleProject(actor, url.searchParams.get('project') || '');
    const month = url.searchParams.get('month') || '';
    if (!calendarMonthPattern.test(month)) throw new RequestError(400, 'Укажите месяц в формате ГГГГ-ММ.');
    const timeZone = project.time_zone;
    const entries = [];
    for (const { state, url, error, notice, manualUrl, publishedAt, dateTime, ...row } of listCalendar.all(project.id, ...calendarRange(month, timeZone))) {
      const localDateTime = convertWallMinute(dateTime, publicationTimeZone, timeZone);
      if (!localDateTime?.startsWith(month)) continue;
      const entry = { ...row, dateTime: localDateTime };
      if (publishedAt) entry.manualPublication = { url: manualUrl, publishedAt };
      else if (state) entry.publication = { state, url, error, notice };
      entries.push(entry);
    }
    entries.sort((left, right) => left.dateTime.localeCompare(right.dateTime));
    return json(res, { month, timeZone, entries });
  }
  if (method === 'GET' && path === '/api/batches') {
    const project = accessibleProject(actor, url.searchParams.get('project') || '');
    scheduleQueue();
    const rows = db.prepare(`SELECT b.*, COUNT(p.id) AS total, COUNT(p.content) AS completed FROM batches b
      LEFT JOIN posts p ON b.id = p.batch_id WHERE b.project_id = ? GROUP BY b.id ORDER BY b.created_at DESC, b.id LIMIT 75`).all(project.id);
    return json(res, rows.map(batchView));
  }
  if (method === 'POST' && path === '/api/projects') {
    adminOnly(actor);
    const input = await readJson(req);
    const data = projectInput(input);
    const id = randomUUID();
    insertProject.run(id, ...data, now(), projectTimeZone(input.timeZone));
    return json(res, getProject.get(id), 201);
  }

  const libraryRoute = /^\/api\/projects\/([a-f0-9-]+)\/materials(?:\/([a-f0-9-]+)(?:\/(image|package))?)?$/.exec(path);
  if (libraryRoute) return await materialsApi(req, res, actor, libraryRoute);
  const projectRoute = /^\/api\/projects\/([a-f0-9-]+)$/.exec(path);
  const tariffRoute = /^\/api\/projects\/([a-f0-9-]+)\/tariff$/.exec(path);
  if (tariffRoute) {
    const project = accessibleProject(actor, tariffRoute[1]);
    if (method === 'GET') return json(res, { ...tariffs.view(project.id), images: zaiImages.quota(project.id), budget:contentBudget.view(project.id) });
    if (method === 'PUT') {
      adminOnly(actor);
      const data = await readJson(req);
      const result = transaction(() => {
        const updated = tariffs.update(project.id, data);
        if (data.imageLimit !== undefined) zaiImages.setLimit(project.id, data.imageLimit);
        if (data.budgetRub !== undefined) contentBudget.setLimit(project.id,data.budgetRub);
        return { ...updated, images: zaiImages.quota(project.id), budget:contentBudget.view(project.id) };
      });
      return json(res, result);
    }
  }
  const connectionRoute = /^\/api\/projects\/([a-f0-9-]+)\/connections(?:\/([a-z]+)(\/check)?)?$/.exec(path);
  if (connectionRoute) {
    const [, id, kind, check] = connectionRoute;
    if (method === 'GET' && !kind) {
      const project = accessibleProject(actor, id);
      return json(res, publisher.settings(project.id));
    }
    if (check && connectionKinds.includes(kind) && method === 'POST') {
      const project = accessibleProject(actor, id);
      const result = await publisher.checkConnection(project.id, kind);
      assertProjectAccess(actor, id);
      return json(res, result);
    }
    if (!check && connectionKinds.includes(kind) && (method === 'PUT' || method === 'DELETE')) {
      const data = method === 'PUT' ? await readJson(req) : null;
      const result = transaction(() => {
        const project = accessibleProject(actor, id);
        if (data) {
          const target = clean(data.target, 40, 'Адрес площадки');
          const token = clean(data.token, 1024, 'Ключ доступа');
          publisher.saveConnection(project.id, kind, target, token);
        } else publisher.disconnect(project.id, kind);
        return publisher.settings(project.id);
      });
      return json(res, result);
    }
  }
  if (method === 'PUT' && projectRoute) {
    const input = await readJson(req);
    const data = projectInput(input);
    const updated = transaction(() => {
      const project = accessibleProject(actor, projectRoute[1]);
      const timeZone = projectTimeZone(input.timeZone, project.time_zone);
      db.prepare('UPDATE projects SET name = ?, city = ?, audience = ?, tone = ?, facts = ?, link = ?, time_zone = ? WHERE id = ?').run(...data, timeZone, project.id);
      return getProject.get(project.id);
    });
    return json(res, updated);
  }
  if (method === 'POST' && path === '/api/plans') {
    const data = await readJson(req);
    const project = accessibleProject(actor, String(data.projectId || ''));
    const brief = clean(data.brief, 1800, 'Задание');
    const supplied = validateTopics(data.topics, 0);
    const count = data.count;
    if (!Number.isInteger(count) || count < 1 || count > 30 || supplied.length > count) throw new RequestError(400, 'Выберите от 1 до 30 постов. Число готовых тем не должно превышать размер пакета.');
    if (!brief && supplied.length < count) throw new RequestError(400, 'Опишите задание или загрузите готовые темы для всех постов.');
    const selectedChannels = planChannels(data.channels);
    return json(res, await buildPlan(actor, project, brief, supplied, count, selectedChannels), 201);
  }

  const batchRoute = /^\/api\/batches\/([a-f0-9-]+)(?:\/(start|retry|export|schedule(?:\/preview)?))?$/.exec(path);
  if (batchRoute) {
    const batch = required(getBatch.get(batchRoute[1]));
    assertProjectAccess(actor, batch.project_id);
    const action = batchRoute[2];
    if (action === 'schedule' || action === 'schedule/preview') return await batchSchedule(req, res, actor, batch, action);
    if (method === 'GET' && !action) {
      if (['queued', 'running'].includes(batch.status)) scheduleQueue();
      return json(res, detail(batch));
    }
    if (method === 'POST' && action === 'start') {
      const data = await readJson(req);
      const titles = validateTopics(data.topics);
      transaction(() => {
        assertProjectAccess(actor, batch.project_id);
        const current = getBatch.get(batch.id);
        if (current.status !== 'draft') throw new RequestError(409, 'Этот пакет уже запущен. Откройте его из истории.');
        const material = current.material_snapshot ? JSON.parse(current.material_snapshot) : null;
        if (material && titles.length !== 5) throw new RequestError(400, 'Для недельного пакета из материала нужны пять тем.');
        if (!pilotBatch(current) && (mode !== 'ai' || current.provider !== provider)) throw new RequestError(409, 'Режим изменился. Соберите новый план для этого режима.');
        const history = projectHistory(current.project_id, current.id);
        const cover = material ? images.get(listPosts.all(current.id)[0].id) : null;
        const selectedChannels = JSON.parse(current.channels);
        db.prepare('DELETE FROM posts WHERE batch_id = ?').run(current.id);
        markTopics(titles, history).forEach((topic, position) => {
          const postId = randomUUID();
          insertPost.run(postId, current.id, position, topic.title, topic.duplicate);
          if (pilotBatch(current)) {
            pilot.enqueue(current.id, 'post', {project:JSON.parse(current.project_snapshot), brief:current.brief, title:topic.title, channels:selectedChannels}, {id:postId, revision:0});
          }
          if (position === 0 && cover) images.save(postId, cover.type, cover.bytes);
        });
        tariffs.reserve(current);
        setStatus.run('queued', '', current.id);
      });
      if (!pilotBatch(batch)) scheduleQueue();
      return json(res, detail(getBatch.get(batch.id)), 202);
    }
    if (method === 'POST' && action === 'retry') {
      transaction(() => {
        assertProjectAccess(actor, batch.project_id);
        if (pilotBatch(batch)) {
          pilot.retry(getBatch.get(batch.id));
          if (getBatch.get(batch.id).status === 'queued') tariffs.reserve(batch);
          return;
        }
        const retry = db.prepare("UPDATE batches SET status = 'queued', error = '', rate_retries = 0 WHERE id = ? AND status = 'failed' AND provider = ?");
        if (!retry.run(batch.id, provider).changes) throw new RequestError(409, 'Повтор доступен для прерванного пакета в исходном режиме.');
        tariffs.reserve(batch);
      });
      scheduleQueue();
      return json(res, detail(getBatch.get(batch.id)), 202);
    }
    if (method === 'GET' && action === 'export') {
      if (batch.status !== 'ready') throw new RequestError(409, 'Выгрузка появится после генерации всех постов.');
      const selectedChannels = JSON.parse(batch.channels);
      const rows = [['Тема', ...selectedChannels.map((key) => channels[key])]];
      for (const post of listPosts.all(batch.id).map(postView)) rows.push([post.title, ...selectedChannels.map((key) => post.content[key])]);
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="amplituda-content.xlsx"' });
      return res.end(xlsx(rows));
    }
  }

  const postRoute = /^\/api\/posts\/([a-f0-9-]+)(?:\/(regenerate(?:\/preview)?|schedule|image|image-generation|review))?$/.exec(path);
  if (postRoute) {
    const post = required(getPost.get(postRoute[1]));
    const batch = getBatch.get(post.batch_id);
    assertProjectAccess(actor, batch.project_id);
    const selectedChannels = JSON.parse(batch.channels);
    if (!post.content) throw new RequestError(409, 'Сначала дождитесь готового текста.');
    if (method === 'POST' && postRoute[2] === 'review') {
      const data = await readJson(req);
      if (!selectedChannels.includes(data.channel)) throw new RequestError(400,'Выберите формат сохранённого текста.');
      const current = required(getPost.get(post.id));
      if (data.revision !== current.revision) throw new RequestError(409,'Текст изменился. Откройте материал заново.');
      assertProjectAccess(actor,batch.project_id);
      const result = await contentBudget.run(batch.project_id, () => reviewText(current,batch.project_id,data.channel));
      assertProjectAccess(actor,batch.project_id);
      if (getPost.get(post.id)?.revision !== data.revision) throw new RequestError(409,'Текст изменился во время проверки. Откройте материал заново.');
      return json(res,result);
    }
    if (postRoute[2] === 'schedule') return await postSchedule(req, res, actor, post, batch, selectedChannels);
    if (postRoute[2] === 'image') return await postImage(req, res, actor, post, batch, url);
    if (postRoute[2] === 'image-generation') {
      const generator = projectImageGenerator(batch.project_id);
      const candidate = url.searchParams.get('preview');
      if (candidate && ['GET','HEAD'].includes(method)) return sendImage(req,res,generator.imageBytes(post,candidate));
      if (method === 'GET') return json(res,generator.imageState(post));
      if (method === 'POST') {
        const data = await readJson(req);
        const prompt = clean(data.prompt,650,'Описание изображения');
        if (!prompt) throw new RequestError(400,'Опишите изображение.');
        const result = transaction(() => {
          assertProjectAccess(actor,batch.project_id);
          const current = required(getPost.get(post.id));
          if (current.revision !== data.revision) throw new RequestError(409,'Публикация изменилась. Откройте её заново.');
          return generator.startImage(current,prompt,batch.project_id);
        });
        return json(res,result,202);
      }
      throw new RequestError(405,'Метод не поддерживается.');
    }
    if (method === 'PUT' && !postRoute[2]) {
      const data = await readJson(req);
      const saved = Object.fromEntries(selectedChannels.map((key) => [key, clean(data.content?.[key], 10_000, channels[key])]));
      if (!Object.values(saved).every(Boolean)) throw new RequestError(400, 'Заполните текст на каждой выбранной площадке.');
      return json(res, savePostRevision(actor, batch, post, saved, data.revision));
    }
    if (method === 'POST' && postRoute[2] === 'regenerate') {
      throw new RequestError(409, 'Обновите страницу, чтобы открыть предпросмотр новой версии.');
    }
    if (method === 'POST' && postRoute[2] === 'regenerate/preview') {
      if (!pilotBatch(batch) && (mode !== 'ai' || batch.provider !== provider)) throw new RequestError(409, 'Для повторной генерации верните исходный режим пакета.');
      if (runningPost.has(post.id)) throw new RequestError(409, 'Этот текст уже обновляется.');
      const data = await readJson(req);
      const note = clean(data.note, 1000, 'Уточнение');
      assertProjectAccess(actor, batch.project_id);
      const current = required(getPost.get(post.id));
      if (current.revision !== data.revision) throw new RequestError(409, 'Текст уже изменился. Откройте публикацию заново.');
      if (runningPost.has(post.id)) throw new RequestError(409, 'Этот текст уже обновляется.');
      if (pilotBatch(batch) && data.pending) return json(res, pilot.preview(String(data.pending), current));
      const saved = JSON.parse(current.content);
      const drafts = Object.fromEntries(selectedChannels.map(key => [key,
        data.drafts === undefined ? saved[key] : clean(data.drafts?.[key],10000,channels[key]) || saved[key]
      ]));
      const edit = {project:JSON.parse(batch.project_snapshot),brief:batch.brief,title:post.title,channels:selectedChannels,drafts,note};
      if (pilotBatch(batch)) {
        const pending = pilot.enqueue(batch.id, 'preview', edit, current);
        return json(res, {pending}, 202);
      }
      runningPost.add(post.id);
      try {
        const written = await contentBudget.run(batch.project_id, () => withProvider(() => rewritePost(edit)));
        assertProjectAccess(actor, batch.project_id);
        if (required(getPost.get(post.id)).revision !== data.revision) {
          throw new RequestError(409, 'Текст уже изменился. Откройте публикацию заново.');
        }
        return json(res, { content: written });
      } catch (error) {
        throw error instanceof RequestError || error instanceof ProviderRateLimit ? error : new RequestError(502, error.message);
      } finally {
        runningPost.delete(post.id);
      }
    }
  }
  throw new RequestError(404, 'Страница не найдена.');
}

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/mark.svg': ['mark.svg', 'image/svg+xml'],
  '/seo.js': ['seo.js', 'text/javascript; charset=utf-8'],
  '/seo.css': ['seo.css', 'text/css; charset=utf-8'],
};

const localHosts = [`127.0.0.1:${port}`, `localhost:${port}`];

function verifySite(req, res) {
  const host = req.headers.host;
  const origin = publicUrl?.origin || `http://${host}`;
  const validHost = publicUrl ? host === publicUrl.host : localHosts.includes(host);
  if (!validHost || (req.headers.origin && req.headers.origin !== origin)) throw new RequestError(403, 'Кабинет принимает запросы со своего адреса.');
  if (!publicUrl) return;
  const protocol = passenger ? req.headers['!~passenger-proto'] : req.headers['x-forwarded-proto'];
  // The Sprinthost Apache config replaces this header after checking its TLS proxy.
  const apacheHttps = sprinthostProxy && req.headers['x-irinochi-proxy-https'] === '1';
  if (protocol !== 'https' && !apacheHttps && !req.socket.encrypted) throw new RequestError(403, 'Откройте кабинет по HTTPS.');
  res.setHeader('Strict-Transport-Security', 'max-age=86400');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

function verifyAdmin(req, res) {
  if (!publicUrl) return;
  const basic = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(req.headers.authorization || '');
  if (basic && timingSafeEqual(digest(Buffer.from(basic[1], 'base64')), credentials)) return;
  res.setHeader('WWW-Authenticate', 'Basic realm="Amplituda Content", charset="UTF-8"');
  throw new RequestError(401, 'Войдите в закрытый кабинет.');
}

function asset(req, res, entry) {
  if (!entry || !['GET', 'HEAD'].includes(req.method)) throw new RequestError(404, 'Страница не найдена.');
  const [filename, type] = entry;
  if (!existsSync(join(import.meta.dirname, 'public', filename))) throw new RequestError(404, 'Страница не найдена.');
  const data = readFileSync(join(import.meta.dirname, 'public', filename));
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
  return res.end(req.method === 'HEAD' ? undefined : data);
}

async function clientPortal(req, res, url) {
  const path = url.pathname.slice('/client'.length);
  const token = clientToken(req.headers.cookie);
  if (path === '/api/login' && req.method === 'POST') {
    const data = await readJson(req);
    const username = clean(data.login, 40, 'Логин').toLowerCase();
    const secret = clean(data.password, 128, 'Пароль');
    const issued = clients.login(username, secret);
    if (!issued) throw new RequestError(401, 'Проверьте логин и пароль или обратитесь в студию.');
    clients.logout(token);
    res.setHeader('Set-Cookie', clientCookie(issued, Boolean(publicUrl)));
    return json(res, { ok: true });
  }
  if (path === '/api/logout' && req.method === 'POST') {
    clients.logout(token);
    res.setHeader('Set-Cookie', clientCookie('', Boolean(publicUrl)));
    return json(res, { ok: true });
  }
  if (path.startsWith('/api/')) {
    const client = requireClient(token);
    return await api(req, res, path, url, { ...client, token, role: 'client' });
  }
  if (path === '/') {
    const entry = clients.session(token) ? assets['/'] : ['client-login.html', 'text/html; charset=utf-8'];
    return asset(req, res, entry);
  }
  if (path === '/client-login.js') return asset(req, res, ['client-login.js', 'text/javascript; charset=utf-8']);
  return asset(req, res, Object.hasOwn(assets, path) && assets[path]);
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    verifySite(req, res);
    const url = new URL(req.url, address);
    const path = url.pathname;
    if (path.startsWith('/studio-worker/')) {
      if (!pilot || req.method !== 'POST') throw new RequestError(404,'Страница не найдена.');
      if (!pilot.authorized(req.headers['x-studio-worker'])) throw new RequestError(403,'Нет доступа.');
      const action = path.slice('/studio-worker/'.length);
      if (action === 'claim') return json(res, pilot.claim());
      if (action === 'image') return json(res,pilot.update(action,{
        id:req.headers['x-studio-task'], lease:req.headers['x-studio-lease'], image:await readImage(req)
      }));
      if (action === 'renew' || action === 'finish') return json(res, pilot.update(action, await readJson(req)));
      throw new RequestError(404,'Страница не найдена.');
    }
    if (path.startsWith('/media/instagram/') && ['GET','HEAD'].includes(req.method)) {
      return sendImage(req, res, required(publisher.instagramMedia(path)));
    }
    if (path === '/client' && ['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(308, { Location: '/client/' });
      return res.end();
    }
    if (path.startsWith('/client/')) return await clientPortal(req, res, url);
    verifyAdmin(req, res);
    if (path.startsWith('/api/')) return await api(req, res, path, url, { role: 'admin' });
    return asset(req, res, Object.hasOwn(assets, path) && assets[path]);
  } catch (error) {
    if (error instanceof ProviderRateLimit && !res.headersSent) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))));
      return json(res, { error: error.message, retryAt: error.retryAt }, 429);
    }
    const expected = error instanceof RequestError || error instanceof PublicationError;
    if (!expected) console.error(error);
    if (!res.headersSent) json(res, { error: expected ? error.message : 'Не удалось выполнить запрос. Попробуйте ещё раз.' }, error.status || 500);
  }
});

if (process.argv.includes('--publish-due')) {
  publisher.run().then((processed) => {
    if (!publisher.enabled) console.log('Publication queue: disabled');
    else if (processed) console.log(`Publication queue: ${processed}`);
  }).catch(() => {
    console.error('Publication queue failed.');
    process.exitCode = 1;
  }).finally(() => db.close());
} else {
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') console.error(`Порт ${port} уже занят другим процессом (возможно, старой копией кабинета). Закройте её или задайте IRINOCHI_PORT.`);
    else console.error(error.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log('Амплитуда · Контент v3 (модуль «Статьи для сайта»), папка: ' + process.cwd());
    scheduleQueue();
    seo.start();
    console.log(`${publicUrl?.origin || address} (${provider})`);
    if (publisher.enabled && !passenger) {
      const pollPublications = () => publisher.run().catch(() => console.error('Publication queue failed.'));
      void pollPublications();
      setInterval(pollPublications, 30_000).unref();
    }
    if (process.platform === 'win32' && process.argv.includes('--open')) {
      execFile('rundll32.exe', ['url.dll,FileProtocolHandler', address], (error) => {
        if (error) console.log(`Open ${address} in your browser.`);
      });
    }
  });
}
