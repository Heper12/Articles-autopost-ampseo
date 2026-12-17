// После публикации: HTTP-проверка адреса с сервера кабинета (не 200 → «не найдена на сайте»), «Сверить снова»;
// чужая запись с тем же адресом → slug_taken и «Опубликовать с другим адресом».
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSeo } from '../app/seo/api.mjs';
import { loadKey, seal } from '../app/seo/crypto.mjs';
import { startSshServer } from './helpers/ssh-server.mjs';

process.env.SEO_ALLOW_NO_IMAGES = '1'; // проверяется публикация, не картинки (правило картинок — tests/round3.test.mjs)
const fakeWp = join(import.meta.dirname, 'helpers', 'fake-wp.mjs');
class RequestError extends Error { constructor(status, message) { super(message); this.status = status; } }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 15_000) { const end = Date.now() + timeout; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await wait(50); } }

let server;
test.before(async () => { server = await startSshServer({ home: mkdtempSync(join(tmpdir(), 'amp-pc-home-')) }); });
test.after(() => server?.close());

function setup(urlCheck) {
  const dataDir = mkdtempSync(join(tmpdir(), 'amp-pc-'));
  const root = mkdtempSync(join(tmpdir(), 'amp-pc-wp-'));
  writeFileSync(join(root, 'wp-config.php'), '<?php');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '', tone TEXT NOT NULL DEFAULT '', facts TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', time_zone TEXT, created_at TEXT NOT NULL DEFAULT '')");
  db.prepare("INSERT INTO projects (id, name, link) VALUES ('p', 'Сайт', 'https://a.ru/')").run();
  const seo = createSeo({ db, transaction: (fn) => fn(), RequestError, readJson: async () => ({}), json: () => {}, dataDir, writer: { urlCheck }, log: { error() {} } });
  db.prepare("INSERT OR IGNORE INTO seo_sites (project_id, domain, target_type, created_at, updated_at) VALUES ('p', 'a.ru', '', 'x', 'x')").run();
  db.prepare("UPDATE seo_sites SET web_root = ?, target_type = 'wp-posts', target_settings = ? WHERE project_id = 'p'").run(root, JSON.stringify({ wp: fakeWp }));
  db.prepare("INSERT INTO seo_connections (project_id, kind, settings, secret, status) VALUES ('p', 'ssh', ?, ?, 'connected')")
    .run(JSON.stringify({ host: '127.0.0.1', port: String(server.port), username: 'u', authType: 'key' }), seal(loadKey(dataDir), 'p/ssh', server.privateKey));
  const insert = (id, slug) => db.prepare(`INSERT INTO seo_articles (id, project_id, status, title, slug, html, generator, created_at, updated_at) VALUES (?, 'p', 'approved', 'Заголовок', ?, '<p>Текст</p>', 'zai', 'x', 'x')`).run(id, slug);
  return { db, seo, root, insert, row: (id) => db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(id) };
}

test('после публикации: адрес из WordPress, HTTP-проверка (404 → не найдена), повторная сверка', async () => {
  const process_ = process.env.SEO_URL_CHECK;
  delete process.env.SEO_URL_CHECK;
  let status = 404;
  const checked = [];
  const { seo, insert, row } = setup(async (url) => { checked.push(url); return { status }; });
  insert('a1', 'kak-vybrat');
  seo.publish('a1');
  const done = await until(() => ['published', 'failed'].includes(row('a1').status) && row('a1').site_http !== null && row('a1'));
  assert.equal(done.status, 'published', done.error);
  assert.equal(done.published_url, 'https://a.ru/kak-vybrat/', 'адрес из wp post list --field=url');
  assert.deepEqual(checked, ['https://a.ru/kak-vybrat/']);
  assert.equal(done.site_http, 404);
  status = 200;
  if (process_ !== undefined) process.env.SEO_URL_CHECK = process_;
});

test('чужая запись с тем же адресом не перезаписывается (slug_taken)', async () => {
  const { seo, root, insert, row } = setup(async () => ({ status: 200 }));
  writeFileSync(join(root, 'wp-state.json'), JSON.stringify({ next: 50, plugin: '', types: [{ name: 'post', label: 'Записи' }], categories: [],
    posts: { 7: { id: '7', type: 'post', slug: 'zanyato', title: 'Чужая', content: '<p>чужой текст</p>', meta: {}, terms: {} } } }));
  insert('a2', 'zanyato');
  seo.publish('a2');
  const failed = await until(() => row('a2').status === 'failed' && row('a2'));
  assert.equal(failed.error_code, 'slug_taken');
  assert.match(failed.error, /создан[а-я]* не сервисом/);
});
