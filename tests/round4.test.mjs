// Раунд 4: сверка «Опубликовано» с сайтом, перегенерация одной картинки, остаток на счёте Z.AI по API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSeo } from '../app/seo/api.mjs';
import { parseAccount } from '../app/ai-settings.mjs';
import { publishArticle } from '../app/seo/publish.mjs';
import { seal, loadKey } from '../app/seo/crypto.mjs';
import { startSshServer } from './helpers/ssh-server.mjs';

class RequestError extends Error { constructor(status, message) { super(message); this.status = status; } }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jpeg = (w = 1200, h = 800) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);

function setup(writer = {}) {
  process.env.SEO_URL_CHECK = '0';
  process.env.SEO_ALLOW_DEMO_PUBLISH = '1';
  const dataDir = mkdtempSync(join(tmpdir(), 'amp-r4-'));
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '', tone TEXT NOT NULL DEFAULT '', facts TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', time_zone TEXT, created_at TEXT NOT NULL DEFAULT '')");
  db.prepare("INSERT INTO projects (id, name, link) VALUES ('p', 'Сайт', 'https://a.ru/')").run();
  const json = (res, data, status = 200) => { res.status = status; res.data = data; };
  const seo = createSeo({ db, transaction: (fn) => fn(), RequestError, readJson: async (req) => JSON.parse(req.text || '{}'), json, dataDir, writer, log: { error() {} } });
  db.prepare("INSERT OR IGNORE INTO seo_sites (project_id, domain, target_type, created_at, updated_at) VALUES ('p', 'a.ru', '', 'x', 'x')").run();
  const call = async (method, path, body) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = { method, headers: { 'content-type': 'application/json' }, text: raw, async *[Symbol.asyncIterator]() { if (raw) yield Buffer.from(raw); } };
    const res = { writeHead() {}, end() {} };
    try { await seo.handle(req, res, path, new URL(`http://x${path}`)); } catch (error) { res.status = error.status; res.data = { error: error.message, code: error.code }; }
    return res;
  };
  return { db, call, dataDir };
}

test('остаток на счёте Z.AI: availableBalance главнее balance, валюта по площадке', () => {
  assert.deepEqual(parseAccount({ balance: 12.5, availableBalance: '10.004', rechargeAmount: 20, giveAmount: 0, totalSpendAmount: 9.996, frozenBalance: 2.5 }, 'USD'),
    { balance: 10, total: 12.5, recharge: 20, gift: 0, spent: 10, frozen: 2.5, currency: 'USD', source: 'Z.AI · счёт' });
  assert.equal(parseAccount({ balance: 99.98 }, 'CNY').balance, 99.98);
});

let server;
test.before(async () => { server = await startSshServer({ home: mkdtempSync(join(tmpdir(), 'amp-r4-home-')) }); });
test.after(() => server?.close());

test('сверка с сайтом: удалённая на сайте и тестовая статьи — «нет на сайте»; «Опубликовать» создаёт запись заново', async () => {
  const { db, call, dataDir } = setup();
  const root = mkdtempSync(join(tmpdir(), 'amp-r4-site-'));
  const ssh = { settings: { host: '127.0.0.1', port: String(server.port), username: 'u', authType: 'key' }, secret: server.privateKey };
  db.prepare("UPDATE seo_sites SET web_root = ?, articles_path = '/blog/', target_type = 'static-dir', target_settings = ? WHERE project_id = 'p'").run(root, JSON.stringify({ dir: '/blog/' }));
  db.prepare("INSERT INTO seo_connections (project_id, kind, settings, secret, status) VALUES ('p', 'ssh', ?, ?, 'connected')").run(JSON.stringify(ssh.settings), seal(loadKey(dataDir), 'p/ssh', ssh.secret));
  const site = { domain: 'a.ru', articlesPath: '/blog/', webRoot: root, target: { type: 'static-dir', settings: { dir: '/blog/' } } };
  const base = { projectId: 'p', metaTitle: 'М', metaDescription: 'Д', lead: 'Лид', html: '<p>Текст статьи</p>' };
  const live = await publishArticle({ article: { ...base, id: 'on', title: 'Есть', slug: 'est' }, site, project: { name: 'А' }, images: [], ssh, dataDir });
  const add = (id, slug, mode, remote, checksum = '') => db.prepare(`INSERT INTO seo_articles (id, project_id, status, title, slug, html, lead, generator, publish_mode, published_url, remote_id, checksum, target_type, published_at, created_at, updated_at)
    VALUES (?, 'p', 'published', ?, ?, '<p>Текст статьи</p>', 'Лид', 'zai', ?, ?, ?, ?, 'static-dir', 'x', 'x', 'x')`).run(id, `Статья ${id}`, slug, mode, `https://a.ru/blog/${slug}/`, remote, checksum);
  add('on', 'est', 'ssh', live.remoteId, live.checksum);
  add('gone', 'udalena', 'ssh', '/blog/udalena/index.html');
  add('dry', 'test', 'dry-run', '');
  assert.equal((await call('POST', '/api/seo/projects/p/sync', {})).status, 202);
  let state;
  for (let i = 0; i < 100; i += 1) { state = (await call('GET', '/api/seo/projects/p/sync')).data; if (!state.running) break; await wait(50); }
  assert.equal(state.error, '');
  assert.equal(state.missing, 2);
  const missing = (await call('GET', '/api/seo/projects/p/articles')).data.filter((a) => a.siteMissing).map((a) => a.id).sort();
  assert.deepEqual(missing, ['dry', 'gone']);
  // «Опубликовать» для пропавшей статьи: старый remoteId сбрасывается, запись создаётся заново.
  db.prepare("INSERT INTO seo_images (id, article_id, role, type, bytes, generator, created_at) VALUES ('c', 'gone', 'cover', 'image/jpeg', ?, 'upload', 'x'), ('h', 'gone', 'hero', 'image/jpeg', ?, 'upload', 'x')").run(jpeg(), jpeg());
  assert.equal((await call('POST', '/api/seo/articles/gone/republish', {})).status, 202);
  let row;
  for (let i = 0; i < 100; i += 1) { row = db.prepare("SELECT * FROM seo_articles WHERE id = 'gone'").get(); if (row.status !== 'publishing' && row.status !== 'approved') break; await wait(50); }
  assert.equal(row.status, 'published', row.error);
  assert.equal(row.site_missing, 0);
  assert.equal(row.publish_mode, 'ssh');
});

test('перегенерация одной картинки: новая обложка, главный экран остаётся', async () => {
  const calls = [];
  const writer = { makeImages: async ({ roles }) => { calls.push(roles); return roles.map((role) => ({ role, type: 'image/jpeg', bytes: jpeg(), prompt: `new ${role}`, generator: 'zai' })); } };
  const { db, call } = setup(writer);
  db.prepare("INSERT INTO seo_analyses (id, project_id, status, started_at) VALUES ('an', 'p', 'ready', 'x')").run();
  db.prepare(`INSERT INTO seo_clusters (id, analysis_id, project_id, name, queries, status) VALUES ('c1', 'an', 'p', 'тема', '[{"q":"тема"}]', 'in_review')`).run();
  db.prepare("INSERT INTO seo_articles (id, project_id, cluster_id, status, title, slug, html, generator, created_at, updated_at) VALUES ('a', 'p', 'c1', 'review', 'Т', 't', '<p>x</p>', 'zai', 'x', 'x')").run();
  db.prepare("INSERT INTO seo_images (id, article_id, role, type, bytes, prompt, generator, created_at) VALUES ('oc', 'a', 'cover', 'image/jpeg', ?, 'old cover', 'zai', 'x'), ('oh', 'a', 'hero', 'image/jpeg', ?, 'old hero', 'zai', 'x')").run(jpeg(), jpeg());
  assert.equal((await call('POST', '/api/seo/articles/a/regenerate', { target: 'images', roles: ['bad'] })).status, 400);
  assert.equal((await call('POST', '/api/seo/articles/a/regenerate', { target: 'images', roles: ['cover'] })).status, 202);
  let row;
  for (let i = 0; i < 100; i += 1) { row = db.prepare("SELECT * FROM seo_articles WHERE id = 'a'").get(); if (row.status !== 'generating') break; await wait(20); }
  assert.equal(row.status, 'review', row.error);
  assert.deepEqual(calls, [['cover']]);
  const prompts = db.prepare("SELECT role, prompt FROM seo_images WHERE article_id = 'a' ORDER BY role").all().map((image) => `${image.role}:${image.prompt}`);
  assert.deepEqual(prompts, ['cover:new cover', 'hero:old hero']);
  assert.equal(JSON.parse(row.image_spec || '{}').pendingRoles, undefined, 'выбор роли — только на одну генерацию');
});
