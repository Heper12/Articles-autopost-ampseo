// Раунд 3: статьи без картинок не уходят на сайт, своя картинка, удаление статьи (в сервисе и на сайте),
// картинки опубликованной статьи, закрытые кластеры, «Идея или ошибка», квота Z.AI, баланс Топвизора, ссылочный профиль, список static.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSeo } from '../app/seo/api.mjs';
import { parseQuota } from '../app/ai-settings.mjs';
import { publishArticle, removeArticle, pushImages, listMarkup } from '../app/seo/publish.mjs';
import { topvisorBalance } from '../app/seo/sources/topvisor.mjs';
import { backlinkSummary } from '../app/seo/sources/webmaster.mjs';
import { startSshServer } from './helpers/ssh-server.mjs';

class RequestError extends Error { constructor(status, message) { super(message); this.status = status; } }
const jpeg = (w = 1200, h = 800) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);

function setup(writer = {}) {
  delete process.env.SEO_ALLOW_NO_IMAGES;
  const dataDir = mkdtempSync(join(tmpdir(), 'amp-r3-'));
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '', tone TEXT NOT NULL DEFAULT '', facts TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', time_zone TEXT, created_at TEXT NOT NULL DEFAULT '')");
  db.prepare("INSERT INTO projects (id, name, link) VALUES ('p', 'Сайт', 'https://a.ru/')").run();
  const replies = [];
  const json = (res, data, status = 200) => { res.status = status; res.data = data; };
  const readJson = async (req) => JSON.parse(req.text || '{}');
  const seo = createSeo({ db, transaction: (fn) => fn(), RequestError, readJson, json, dataDir, writer, log: { error() {} } });
  db.prepare("INSERT OR IGNORE INTO seo_sites (project_id, domain, target_type, created_at, updated_at) VALUES ('p', 'a.ru', '', 'x', 'x')").run();
  const call = async (method, path, body, headers = {}) => {
    const raw = Buffer.isBuffer(body) ? body : body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
    const req = { method, headers: { 'content-type': 'application/json', ...headers }, text: Buffer.isBuffer(body) ? '' : raw.toString(), async *[Symbol.asyncIterator]() { if (raw.length) yield raw; } };
    const res = { writeHead(status, headers) { res.status = status; res.headers = headers; }, end(body) { res.body = body ? String(body) : ''; } };
    try { await seo.handle(req, res, path, new URL(`http://x${path}`)); } catch (error) { res.status = error.status; res.data = { error: error.message, code: error.code }; }
    replies.push(res);
    return res;
  };
  const article = (id, status = 'review', extra = {}) => {
    db.prepare(`INSERT INTO seo_articles (id, project_id, cluster_id, status, title, slug, html, generator, publish_mode, published_url, created_at, updated_at) VALUES (?, 'p', ?, ?, 'Заголовок', ?, '<p>Текст</p>', 'zai', ?, ?, 'x', 'x')`)
      .run(id, extra.cluster || null, status, `slug-${id}`, extra.mode || '', extra.url || '');
  };
  return { db, seo, call, article, dataDir };
}
async function liveTarget(db, dataDir) {
  const { seal, loadKey } = await import('../app/seo/crypto.mjs');
  db.prepare("UPDATE seo_sites SET web_root = '/var/www', target_type = 'wp-posts', target_settings = '{}' WHERE project_id = 'p'").run();
  db.prepare("INSERT INTO seo_connections (project_id, kind, settings, secret, status) VALUES ('p', 'ssh', ?, ?, 'connected')").run(JSON.stringify({ host: 'h.ru', username: 'u' }), seal(loadKey(dataDir), 'p/ssh', 'key'));
}

test('без настоящих картинок статья на сайт не уходит; тестовая публикация — можно; своя картинка снимает запрет', async () => {
  const { db, call, article, dataDir } = setup();
  article('a1');
  db.prepare("INSERT INTO seo_images (id, article_id, role, type, bytes, generator, created_at) VALUES ('i1', 'a1', 'cover', 'image/svg+xml', 'x', 'placeholder', 'x')").run();
  // Цели нет → тестовая публикация, картинки не требуются.
  const dry = await call('POST', '/api/seo/articles/a1/approve', { when: 'slot' });
  assert.equal(dry.status, 200, JSON.stringify(dry.data));
  db.prepare("UPDATE seo_articles SET status = 'review', scheduled_at = NULL WHERE id = 'a1'").run();
  // Живая цель (SSH + WordPress) — без JPEG/PNG обложки и hero утвердить нельзя.
  await liveTarget(db, dataDir);
  const view = await call('GET', '/api/seo/articles/a1');
  assert.match(view.data.imagesProblem, /нет обложки и картинки главного экрана \(стоит заглушка\)/);
  // Своя картинка: только JPEG/PNG, не меньше 600×300.
  assert.equal((await call('POST', '/api/seo/articles/a1/images/cover', Buffer.from('<svg/>'), { 'content-type': 'image/svg+xml' })).status, 415);
  assert.equal((await call('POST', '/api/seo/articles/a1/images/cover', jpeg(300, 200), { 'content-type': 'image/jpeg' })).status, 400);
  const up = await call('POST', '/api/seo/articles/a1/images/cover', jpeg(), { 'content-type': 'image/jpeg' });
  assert.equal(up.status, 200);
  assert.match(up.data.imagesProblem, /нет картинки главного экрана/);
  await call('POST', '/api/seo/articles/a1/images/hero', jpeg(1600, 900), { 'content-type': 'image/jpeg' });
  const ok = await call('GET', '/api/seo/articles/a1');
  assert.equal(ok.data.imagesProblem, '');
  assert.deepEqual(ok.data.images.map((image) => `${image.role}:${image.generator}`).sort(), ['cover:upload', 'hero:upload']);
});

test('правило картинок: approve при живой цели — 409 no_images; планировщик пропускает такую статью', async () => {
  const { db, call, article, dataDir } = setup();
  await liveTarget(db, dataDir);
  article('a2');
  const res = await call('POST', '/api/seo/articles/a2/approve', { when: 'slot' });
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'no_images');
  assert.match(res.data.error, /Без картинок статья на сайт не уходит/);
  const overview = await call('GET', '/api/seo/projects/p');
  assert.equal(overview.data.scheduler.waitingImages, 1);
});

test('удаление статьи: из очереди — тема снова свободна; тестовая публикация — файлы удаляются', async () => {
  const { db, call, article, dataDir } = setup();
  db.prepare("INSERT INTO seo_analyses (id, project_id, status, started_at) VALUES ('an', 'p', 'ready', 'x')").run();
  db.prepare("INSERT INTO seo_clusters (id, analysis_id, project_id, name, status) VALUES ('c1', 'an', 'p', 'тема', 'in_review')").run();
  article('d1', 'review', { cluster: 'c1' });
  const res = await call('DELETE', '/api/seo/articles/d1', { fromSite: true });
  assert.deepEqual(res.data, { ok: true, site: 'none' });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM seo_articles WHERE id = 'd1'").get().n, 0);
  assert.equal(db.prepare("SELECT status FROM seo_clusters WHERE id = 'c1'").get().status, 'need_article');
  article('d2', 'published', { mode: 'dry-run' });
  const dir = join(dataDir, 'published', 'p', 'slug-d2');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), 'x');
  await call('DELETE', '/api/seo/articles/d2', {});
  assert.ok(!existsSync(dir));
  article('d3', 'generating');
  assert.equal((await call('DELETE', '/api/seo/articles/d3', {})).status, 409);
});

test('опубликованная статья: перегенерировать можно только картинки; закрытые кластеры; отзывы о сервисе', async () => {
  const { db, call, article } = setup();
  db.prepare("INSERT INTO seo_analyses (id, project_id, status, started_at) VALUES ('an', 'p', 'ready', 'x')").run();
  db.prepare(`INSERT INTO seo_clusters (id, analysis_id, project_id, name, queries, demand, status) VALUES ('c1', 'an', 'p', 'септик под ключ', '[{"q":"септик под ключ"},{"q":"септик цена"}]', 900, 'published')`).run();
  article('p1', 'published', { cluster: 'c1', mode: 'ssh', url: 'https://a.ru/septik/' });
  assert.equal((await call('POST', '/api/seo/articles/p1/regenerate', { target: 'text' })).status, 409);
  assert.equal((await call('POST', '/api/seo/articles/p1/push-images', {})).status, 409, 'без remote_id догружать некуда');
  const covered = await call('GET', '/api/seo/projects/p/covered');
  assert.equal(covered.data.length, 1);
  assert.deepEqual({ name: covered.data[0].name, queries: covered.data[0].queries, demand: covered.data[0].demand, live: covered.data[0].live, url: covered.data[0].url },
    { name: 'септик под ключ', queries: 2, demand: 900, live: true, url: 'https://a.ru/septik/' });
  assert.equal((await call('POST', '/api/seo/feedback', { kind: 'joke', text: 'x' })).status, 400);
  const made = await call('POST', '/api/seo/feedback', { kind: 'bug', text: 'Кнопка не нажимается', view: 'seo-review', projectId: 'p' });
  assert.equal(made.status, 201);
  assert.equal(made.data.projectName, 'Сайт');
  const updated = await call('PUT', `/api/seo/feedback/${made.data.id}`, { status: 'done', note: 'исправлено' });
  assert.equal(updated.data.status, 'done');
  assert.equal((await call('GET', '/api/seo/feedback')).data.length, 1);
  await call('DELETE', `/api/seo/feedback/${made.data.id}`);
  assert.equal((await call('GET', '/api/seo/feedback')).data.length, 0);
});

test('квота Z.AI: уровень подписки и окна (5 часов, неделя, MCP); ссылочный профиль; список статей static', () => {
  const quota = parseQuota({ level: 'pro', limits: [
    { type: 'TOKENS_LIMIT', percentage: 12.4, nextResetTime: 1779792169974 }, { type: 'TOKENS_LIMIT', percentage: 140 },
    { type: 'TIME_LIMIT', usage: 1000, currentValue: 10, remaining: 990, percentage: 1 }] });
  assert.equal(quota.plan, 'GLM Coding Pro');
  assert.deepEqual(quota.windows.map((item) => [item.kind, item.percent]), [['session', 12], ['week', 100], ['mcp', 1]]);
  assert.equal(quota.windows[2].remaining, 990);
  const links = backlinkSummary({ count: 3, links: [
    { source_url: 'https://www.forum.ru/t/1', destination_url: 'https://a.ru/', discovery_date: '2026-10-01' },
    { source_url: 'https://forum.ru/t/2', destination_url: 'https://a.ru/x', source_last_access_date: '2026-12-01T00:00:00' },
    { source_url: 'https://blog.ru/p', destination_url: 'https://a.ru/' }], history: [{ date: '2026-11-01T00:00:00', value: 2 }] });
  assert.equal(links.total, 3);
  assert.deepEqual(links.domains.map((item) => [item.domain, item.links, item.lastSeen]), [['forum.ru', 2, '2026-12-01'], ['blog.ru', 1, '']]);
  assert.match(listMarkup([{ slug: 'a', title: 'A <b>', publishedAt: '2026-12-01T10:00:00Z' }]), /<a href="a\/">A &lt;b&gt;<\/a>/);
});

test('баланс Топвизора: get/bank_2/info пустой → сумма операций get/bank_2/history; проверка позиций не вызывается', async () => {
  const calls = [];
  const http = async (url, options) => {
    calls.push(url.replace('https://api.topvisor.com/v2/json/', ''));
    const body = url.endsWith('bank_2/info') ? { result: [] } : { result: [{ date: '2026-12-01', sum: '1000' }, { date: '2026-11-01', sum: '-250.5' }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await topvisorBalance({ settings: { userId: '42' }, secret: 'k' }, { http });
  assert.equal(result.balance, 749.5);
  assert.equal(result.operations, 2);
  assert.deepEqual(calls, ['get/bank_2/info', 'get/bank_2/history']);
});

let server;
test.before(async () => { server = await startSshServer({ home: mkdtempSync(join(tmpdir(), 'amp-r3-home-')) }); });
test.after(() => server?.close());

test('static по SSH: список статей раздела, удаление только своей страницы, догрузка картинок', async () => {
  const root = mkdtempSync(join(tmpdir(), 'amp-r3-site-'));
  const ssh = { settings: { host: '127.0.0.1', port: String(server.port), username: 'u', authType: 'key' }, secret: server.privateKey };
  const site = { domain: 'a.ru', articlesPath: '/blog/', webRoot: root, target: { type: 'static-dir', settings: { dir: '/blog/' } } };
  const images = [{ role: 'cover', type: 'image/jpeg', bytes: jpeg() }, { role: 'hero', type: 'image/jpeg', bytes: jpeg(1600, 900) }];
  const base = { projectId: 'p', metaTitle: 'М', metaDescription: 'Д', lead: 'Лид', html: '<p>Текст</p>' };
  const first = { ...base, id: 'id-1', title: 'Первая', slug: 'pervaya' };
  const second = { ...base, id: 'id-2', title: 'Вторая', slug: 'vtoraya' };
  await publishArticle({ article: first, site, project: { name: 'А' }, images, ssh, dataDir: root, list: [] });
  const published = await publishArticle({ article: second, site, project: { name: 'А' }, images, ssh, dataDir: root,
    list: [{ id: 'id-1', slug: 'pervaya', title: 'Первая', lead: 'Лид', publishedAt: '2026-12-01T00:00:00Z' }] });
  const index = readFileSync(join(root, 'blog', 'index.html'), 'utf8');
  assert.match(index, /<!--amp:list-->[\s\S]*Вторая[\s\S]*Первая[\s\S]*<!--\/amp:list-->/, 'новая статья выше');
  assert.equal(JSON.parse(readFileSync(join(root, 'blog', 'amp-articles.json'), 'utf8')).length, 2);
  // Догрузка картинок для static — полная публикация с защитой от правок.
  const pushed = await pushImages({ site, ssh, project: { name: 'А' }, article: { ...second, remoteId: published.remoteId, checksum: published.checksum }, images, list: [] });
  assert.ok(pushed.checksum);
  // Чужая страница (без нашего amp-id) не удаляется.
  mkdirSync(join(root, 'blog', 'chuzhaya'), { recursive: true });
  writeFileSync(join(root, 'blog', 'chuzhaya', 'index.html'), '<html><head></head><body>чужая</body></html>');
  await assert.rejects(removeArticle({ site, ssh, project: { name: 'А' }, article: { ...base, id: 'id-3', title: 'Ч', slug: 'chuzhaya' } }), /не сервисом/);
  assert.ok(existsSync(join(root, 'blog', 'chuzhaya', 'index.html')));
  const removed = await removeArticle({ site, ssh, project: { name: 'А' }, article: { ...first, remoteId: '/blog/pervaya/index.html' }, list: [{ id: 'id-2', slug: 'vtoraya', title: 'Вторая', publishedAt: '2026-12-02T00:00:00Z' }] });
  assert.equal(removed.removed, true);
  assert.ok(!existsSync(join(root, 'blog', 'pervaya')));
  assert.doesNotMatch(readFileSync(join(root, 'blog', 'index.html'), 'utf8'), /Первая/);
});

test('превью в дизайне сайта: страница статьи сайта без скриптов, в ней — наш текст, стили сайта через <base>', async () => {
  const sample = '<html><head><title>Старая</title><script>alert(1)</script><link rel="stylesheet" href="/theme.css"></head><body><header>Меню</header><article><h1>Старая</h1><p>старый текст</p></article></body></html>';
  const urls = [];
  const { call, article } = setup({ urlGet: async (url) => { urls.push(url); return { ok: true, status: 200, type: 'text/html', text: sample }; } });
  article('s1', 'published', { mode: 'ssh', url: 'https://a.ru/old/' });
  article('s2', 'review');
  const res = await call('GET', '/api/seo/articles/s2/site-preview', undefined, { host: 'content.ampseo.ru', 'x-forwarded-proto': 'https' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual(urls, ['https://a.ru/old/'], 'образец — опубликованная статья сайта');
  assert.match(res.body, /<base href="https:\/\/a\.ru\/">/);
  assert.match(res.body, /<p>Текст<\/p>/);
  assert.match(res.body, /<header>Меню<\/header>/);
  assert.doesNotMatch(res.body, /alert\(1\)|старый текст/);
  assert.match(res.headers['Content-Security-Policy'], /sandbox/);
});
