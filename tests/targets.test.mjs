import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { aiConfig, createAiSettings, maskKey } from '../app/ai-settings.mjs';
import { seoSchema } from '../app/seo/db.mjs';
import { sectionsFromUrls, staticDirsFromFiles } from '../app/seo/detect.mjs';
import { applyTemplate, extractRegion, publishTarget } from '../app/seo/publish.mjs';
import { checksum, migrateCms, normalizeContent, sign, targetInput, verify } from '../app/seo/targets.mjs';

class RequestError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new RequestError(status, message); };

test('targetInput: валидация по типам, запрет метасимволов и выхода из корня', () => {
  assert.deepEqual(targetInput('wp-plugin', { transport: 'rest', restUrl: 'https://a.ru/wp-json/amp-content/v1', sectionSlug: 'stati', junk: 1 }, fail),
    { type: 'wp-plugin', settings: { transport: 'rest', restUrl: 'https://a.ru/wp-json/amp-content/v1', sectionSlug: 'stati' } });
  assert.equal(targetInput('static-dir', { dir: 'blog' }, fail).settings.dir, '/blog/');
  assert.deepEqual(targetInput('', {}, fail), { type: '', settings: {} });
  assert.throws(() => targetInput('hook', { transport: 'ssh', command: '/bin/hook; rm -rf /' }, fail), /Команда хука/);
  assert.throws(() => targetInput('hook', { transport: 'ssh', command: '/bin/$(id)' }, fail), /Команда хука/);
  assert.equal(targetInput('hook', { transport: 'ssh', command: 'php /home/u/amp-receiver.php' }, fail).settings.command, 'php /home/u/amp-receiver.php');
  assert.throws(() => targetInput('hook', { transport: 'http', url: 'http://a.ru/r.php' }, fail), /https/);
  assert.throws(() => targetInput('static-dir', { dir: '/blog/../../etc' }, fail), /Каталог/);
  assert.throws(() => targetInput('modx-parent', {}, fail), /родитель/);
  assert.throws(() => targetInput('wp-cpt-existing', {}, fail), /тип записей/i);
  assert.throws(() => targetInput('wp-plugin', { transport: 'rest' }, fail), /REST/);
  assert.throws(() => targetInput('ftp', {}, fail), /Неизвестный/);
});

test('migrateCms: старое поле cms → цель, настройки из SSH', () => {
  assert.deepEqual(migrateCms('modx', { host: 'h', parentId: '7', templateId: '3', php: '/usr/bin/php8' }), { type: 'modx-parent', settings: { parentId: '7', templateId: '3', php: '/usr/bin/php8' } });
  assert.deepEqual(migrateCms('wordpress', { wp: '/usr/local/bin/wp' }), { type: 'wp-posts', settings: { wp: '/usr/local/bin/wp' } });
  assert.deepEqual(migrateCms('static', {}, '/stati/'), { type: 'static-dir', settings: { dir: '/stati/' } });
});

test('миграция БД: существующие сайты получают target из cms и SSH-настроек', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE seo_sites (project_id TEXT PRIMARY KEY, domain TEXT NOT NULL DEFAULT '', articles_path TEXT NOT NULL DEFAULT '/blog/', cms TEXT NOT NULL DEFAULT 'static',
      web_root TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT 'review', per_week INTEGER NOT NULL DEFAULT 3, publish_days TEXT NOT NULL DEFAULT '[1,3,5]',
      publish_time TEXT NOT NULL DEFAULT '10:00', author TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE seo_connections (project_id TEXT NOT NULL, kind TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}', secret BLOB, status TEXT NOT NULL DEFAULT 'unchecked',
      error TEXT NOT NULL DEFAULT '', checked_at TEXT, PRIMARY KEY (project_id, kind));
    INSERT INTO projects VALUES ('m'), ('w'), ('s');
    INSERT INTO seo_sites (project_id, cms, articles_path, created_at, updated_at) VALUES ('m', 'modx', '/blog/', 'x', 'x'), ('w', 'wordpress', '/blog/', 'x', 'x'), ('s', 'static', '/poleznoe/', 'x', 'x');
    INSERT INTO seo_connections (project_id, kind, settings) VALUES ('m', 'ssh', '{"host":"h","parentId":"5","coverTv":"img"}');`);
  seoSchema(db);
  const rows = Object.fromEntries(db.prepare('SELECT project_id, target_type, target_settings FROM seo_sites').all().map((row) => [row.project_id, [row.target_type, JSON.parse(row.target_settings)]]));
  assert.deepEqual(rows, { m: ['modx-parent', { parentId: '5', coverTv: 'img' }], w: ['wp-posts', {}], s: ['static-dir', { dir: '/poleznoe/' }] });
  seoSchema(db); // повтор не ломает
  assert.equal(db.prepare("SELECT target_type FROM seo_sites WHERE project_id = 'm'").get().target_type, 'modx-parent');
  assert.ok(db.prepare('PRAGMA table_info(seo_articles)').all().some((column) => column.name === 'checksum'));
});

test('checksum: нормализация пробелов и переводов строк', () => {
  assert.equal(normalizeContent(' <p>a</p>\r\n\r\n  <p>b</p> '), '<p>a</p> <p>b</p>');
  assert.equal(checksum('<p>a</p>\r\n<p>b</p>'), checksum('<p>a</p>   <p>b</p>'));
  assert.notEqual(checksum('<p>a</p>'), checksum('<p>A</p>'));
  assert.match(checksum('x'), /^[0-9a-f]{64}$/);
});

test('HMAC: подпись метода + маршрута + nonce, окно 300 с, постоянное сравнение', () => {
  const now = 1_800_000_000_000;
  const parts = { timestamp: now / 1000, nonce: 'n'.repeat(32), method: 'POST', route: '/articles', body: '{"a":1}' };
  const signature = sign('secret-secret-123', parts);
  assert.match(signature, /^sha256=[0-9a-f]{64}$/);
  assert.equal(verify('secret-secret-123', parts, signature, now), true);
  assert.equal(verify('secret-secret-123', { ...parts, body: '{"a":2}' }, signature, now), false);
  assert.equal(verify('secret-secret-123', { ...parts, method: 'PUT' }, signature, now), false);
  assert.equal(verify('secret-secret-123', { ...parts, route: '/articles/x' }, signature, now), false);
  assert.equal(verify('secret-secret-123', { ...parts, nonce: 'm'.repeat(32) }, signature, now), false);
  assert.equal(verify('secret-secret-123', { ...parts, nonce: 'short' }, sign('secret-secret-123', { ...parts, nonce: 'short' }), now), false);
  assert.equal(verify('other-secret-1234', parts, signature, now), false);
  const old = { ...parts, timestamp: parts.timestamp - 301 };
  assert.equal(verify('secret-secret-123', old, sign('secret-secret-123', old), now), false);
  assert.equal(verify('secret-secret-123', parts, 'sha256=00', now), false);
});

test('шаблон static-dir со статьи-образца: мета, JSON-LD, тело в <article>, маркеры', () => {
  const sample = `<!DOCTYPE html><html><head><title>Старая</title><meta name="description" content="старое"><link rel="canonical" href="https://a.ru/blog/old/">
<script type="application/ld+json">{"@type":"Article","headline":"Старая"}</script></head>
<body><header><nav>меню</nav></header><h1 class="t">Старая</h1><article class="post"><p>старый текст</p></article><footer>подвал</footer></body></html>`;
  const html = applyTemplate(sample, { article: { id: 'a1', title: 'Новая <статья>', metaTitle: 'Мета', metaDescription: 'Описание', lead: 'Лид', html: '<p>Новый</p>' }, url: 'https://a.ru/blog/new/', images: { hero: 'hero.jpg' } });
  assert.match(html, /<title>Мета<\/title>/);
  assert.match(html, /<meta name="description" content="Описание">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/a.ru\/blog\/new\/">/);
  assert.match(html, /<meta name="amp-id" content="a1">/);
  assert.equal((html.match(/application\/ld\+json/g) || []).length, 1);
  assert.match(html, /<h1 class="t">Новая &lt;статья&gt;<\/h1>/);
  assert.ok(!html.includes('старый текст') && html.includes('<nav>меню</nav>') && html.includes('<footer>подвал</footer>'));
  assert.equal(extractRegion(html), '<p class="amp-hero"><img src="hero.jpg" alt="Новая &lt;статья&gt;"></p>\n<p class="lead">Лид</p>\n<p>Новый</p>');
  const marked = applyTemplate('<html><head></head><body><div><!--amp:content-->x<!--/amp:content--></div></body></html>', { article: { title: 'T', html: '<p>y</p>' }, url: 'https://a.ru/b/' });
  assert.equal(extractRegion(marked), '<p>y</p>');
  assert.throws(() => applyTemplate('<html><head></head><body><div>x</div></body></html>', { article: { title: 'T', html: '' }, url: 'u' }), /не найден блок/);
});

test('автоопределение: разделы sitemap и каталоги статических статей', () => {
  const urls = ['https://a.ru/', 'https://a.ru/uslugi/a/', 'https://a.ru/uslugi/b/', 'https://a.ru/uslugi/c/', 'https://a.ru/uslugi/d/', 'https://a.ru/blog/1/', 'https://a.ru/blog/2/', 'https://a.ru/blog/3/', 'https://a.ru/x/1/'];
  assert.deepEqual(sectionsFromUrls(urls), [{ path: '/blog/', count: 3 }, { path: '/uslugi/', count: 4 }]);
  const files = ['./index.html', './stati/a/index.html', './stati/b/index.html', './stati/c/index.html', './news/1.html', './news/2.html', './news/3.html', './news/4.html', './about/index.html'];
  assert.deepEqual(staticDirsFromFiles(files).map((item) => [item.dir, item.pages]), [['/news/', 4], ['/stati/', 3]]);
  assert.equal(staticDirsFromFiles(files)[1].sample, '/stati/a/index.html');
});

test('publishTarget: http-транспорт без SSH, но с секретом; без цели — тестовая', () => {
  const base = { domain: 'a.ru', articlesPath: '/blog/', webRoot: '' };
  assert.equal(publishTarget({ ...base, target: { type: '', settings: {} } }, null).mode, 'dry-run');
  const rest = { ...base, target: { type: 'wp-plugin', settings: { transport: 'rest', restUrl: 'https://a.ru/wp-json/amp-content/v1' } } };
  assert.match(publishTarget(rest, null, '').reason, /токен/);
  assert.deepEqual(publishTarget(rest, null, 'token'), { mode: 'http', host: 'a.ru', targetType: 'wp-plugin' });
  assert.match(publishTarget({ ...base, target: { type: 'static-dir', settings: {} } }, null).reason, /SSH/);
});

test('ИИ и ключи: ключ шифруется, наружу — только маска, env — запасной вариант', () => {
  const db = new DatabaseSync(':memory:');
  const saved = process.env.ZAI_API_KEY;
  process.env.ZAI_API_KEY = 'env-key-0000';
  const settings = createAiSettings({ db, key: randomBytes(32), RequestError });
  try {
    assert.deepEqual(settings.view().apiKey, { saved: true, mask: '••••0000', source: 'env' });
    const view = settings.save({ apiKey: 'sk-secret-value-9876', textModel: 'glm-5.3-air', reasoningEffort: 'high', maxTokens: 8192, baseUrlPreset: 'coding', images: { enabled: false, monthlyLimit: 5 } });
    assert.deepEqual(view.apiKey, { saved: true, mask: '••••9876', source: 'db' });
    assert.ok(!JSON.stringify(view).includes('sk-secret-value-9876'));
    const raw = db.prepare("SELECT value, secret FROM app_settings WHERE key = 'ai'").get();
    assert.ok(!raw.value.includes('sk-secret') && !Buffer.from(raw.secret).toString('latin1').includes('sk-secret'), 'ключ в БД зашифрован');
    assert.equal(view.baseUrlPreset, 'coding');
    const config = aiConfig();
    assert.equal(config.apiKey, 'sk-secret-value-9876');
    assert.equal(config.textModel, 'glm-5.3-air');
    assert.equal(config.maxTokens, 8192);
    assert.equal(config.images.enabled, false);
    assert.equal(config.images.monthlyLimit, 5);
    assert.equal(settings.save({ textModel: 'glm-5.3' }).apiKey.mask, '••••9876', 'ключ без поля сохраняется');
    assert.deepEqual(settings.save({ apiKey: null }).apiKey, { saved: true, mask: '••••0000', source: 'env' });
    assert.throws(() => settings.save({ maxTokens: 10 }), /1024/);
    assert.throws(() => settings.save({ baseUrl: 'http://evil' }), /https/);
    assert.throws(() => settings.save({ apiKey: 'a b' }), /без пробелов/);
    assert.equal(maskKey(''), '');
  } finally {
    settings.close();
    if (saved === undefined) delete process.env.ZAI_API_KEY; else process.env.ZAI_API_KEY = saved;
  }
});

test('ИИ и ключи: проверка ключа тестовым запросом (без сети)', async () => {
  const db = new DatabaseSync(':memory:');
  const calls = [];
  const http = async (url, options) => { calls.push({ url, auth: options.headers.Authorization }); return { ok: options.headers.Authorization === 'Bearer good-key-1234', status: 401, body: null }; };
  const demo = process.env.SEO_DEMO;
  delete process.env.SEO_DEMO;
  const settings = createAiSettings({ db, key: randomBytes(32), RequestError, http });
  try {
    settings.save({ apiKey: 'good-key-1234' });
    const ok = await settings.check();
    assert.equal(ok.ok, true);
    assert.equal(calls[0].url, 'https://api.z.ai/api/paas/v4/chat/completions');
    assert.equal(settings.view().checkStatus, 'ok');
    const bad = await settings.check({ apiKey: 'bad-key-0000' });
    assert.deepEqual(bad, { ok: false, error: 'Z.AI отклонил ключ (HTTP 401).' });
    assert.equal(settings.view().checkStatus, 'ok', 'проверка несохранённого ключа не меняет статус');
  } finally {
    settings.close();
    if (demo !== undefined) process.env.SEO_DEMO = demo;
  }
});

test('markdown → HTML: заголовки, таблицы, списки, код, экранирование, безопасные ссылки', async () => {
  const { markdownToHtml } = await import('../app/seo/markdown.mjs');
  const html = markdownToHtml('# Т <b>\n\n| A | B |\n|---|---|\n| `x|y` | **ж** |\n\n1. раз\n2. [ссылка](https://a.ru) [плохая](javascript:alert(1))\n\n```\n<php>\n```');
  assert.match(html, /<h1>Т &lt;b&gt;<\/h1>/);
  assert.match(html, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td><code>x\|y<\/code><\/td><td><strong>ж<\/strong><\/td><\/tr>/);
  assert.match(html, /<ol><li>раз<\/li><li><a href="https:\/\/a.ru" rel="noopener">ссылка<\/a> \[плохая\]\(javascript:alert\(1\)\)<\/li><\/ol>/);
  assert.match(html, /<pre><code>&lt;php&gt;<\/code><\/pre>/);
});
