// API v2: цель публикации, автоопределение, связь статьи с сайтом (checksum, force, republish), «ИИ и ключи».
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSshServer } from './helpers/ssh-server.mjs';

const dataDir = mkdtempSync(join(tmpdir(), 'amp-v2-'));
const home = mkdtempSync(join(tmpdir(), 'amp-v2-home-'));
const webRoot = mkdtempSync(join(tmpdir(), 'amp-v2-site-'));
const port = 5000 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
let server;
let ssh;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error('Не дождались результата'); await wait(100); }
}
async function call(method, path, body) {
  const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const type = response.headers.get('content-type') || '';
  return { status: response.status, data: type.includes('json') ? await response.json() : await response.text() };
}

test.before(async () => {
  ssh = await startSshServer({ home });
  server = spawn(process.execPath, ['app/server.mjs'], {
    cwd: join(import.meta.dirname, '..'), stdio: 'ignore',
    env: { ...process.env, IRINOCHI_DATA_DIR: dataDir, IRINOCHI_PORT: String(port), IRINOCHI_AI_PROVIDER: 'none', SEO_DEMO: '1', SEO_SCHEDULER: '0', SEO_ALLOW_DEMO_PUBLISH: '1', SEO_ALLOW_NO_IMAGES: '1',
      ZAI_API_KEY: 'env-fallback-key-7777', IRINOCHI_SOCIAL_KEY: '', SEO_PUBLISH_DRY_RUN: '' },
  });
  await until(() => fetch(base + '/api/state').then((r) => r.ok).catch(() => false));
});
test.after(() => { server?.kill(); ssh?.close(); rmSync(dataDir, { recursive: true, force: true }); });

test('ИИ и ключи: GET/PUT без утечки ключа, маска, env как запасной, check в демо', async () => {
  let state = (await call('GET', '/api/state')).data;
  assert.equal(state.mode, 'unavailable', 'env: IRINOCHI_AI_PROVIDER=none');
  let res = await call('GET', '/api/settings/ai');
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.apiKey, { saved: true, mask: '••••7777', source: 'env' });
  assert.equal(res.data.textModel, 'glm-5.3');
  res = await call('PUT', '/api/settings/ai', { apiKey: 'zai-db-secret-key-4321', baseUrlPreset: 'coding', images: { enabled: true, monthlyLimit: 12 } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.apiKey, { saved: true, mask: '••••4321', source: 'db' });
  state = (await call('GET', '/api/state')).data;
  assert.deepEqual([state.mode, state.provider, state.model], ['ai', 'zai', 'glm-5.3'], 'генератор пакетов подхватил ключ без перезапуска');
  assert.equal(res.data.baseUrl, 'https://api.z.ai/api/coding/paas/v4');
  assert.equal(res.data.images.monthlyLimit, 12);
  for (const path of ['/api/settings/ai']) assert.ok(!JSON.stringify((await call('GET', path)).data).includes('zai-db-secret-key'), 'ключ не уходит наружу');
  assert.equal((await call('PUT', '/api/settings/ai', { reasoningEffort: 'extreme' })).status, 400);
  assert.equal((await call('PUT', '/api/settings/ai', { baseUrl: 'https://127.0.0.1/v4' })).status, 400, 'IP-адрес API запрещён');
  assert.equal((await call('PUT', '/api/settings/ai', { baseUrl: 'https://zai.internal/v4' })).status, 400, 'внутренний хост запрещён');
  assert.equal((await call('POST', '/api/settings/ai/check', { apiKey: 'short' })).status, 400);
  res = await call('POST', '/api/settings/ai/check');
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, false);
  assert.equal(res.data.demo, true);
  const raw = readdirSync(dataDir).filter((name) => name.includes('.sqlite')).map((name) => readFileSync(join(dataDir, name)).toString('latin1')).join('');
  assert.ok(!raw.includes('zai-db-secret-key'), 'в файле БД ключ только зашифрованным');
});

test('цель публикации: PUT/GET, валидация, секрет не отдаётся, автоопределение и проверка по SSH', async () => {
  const pid = (await call('GET', '/api/state')).data.projects[0].id;
  await call('PUT', `/api/seo/projects/${pid}/site`, { domain: 'ampseo.ru', webRoot });
  let res = await call('GET', `/api/seo/projects/${pid}`);
  assert.equal(res.data.site.target.type, '', 'новый сайт — без цели');
  assert.equal(res.data.site.target.configured, false);
  assert.equal((await call('GET', `/api/seo/projects/${pid}/publish-target`)).data.mode, 'dry-run');
  await call('PUT', `/api/seo/projects/${pid}/site`, { cms: 'wordpress' });
  assert.equal((await call('GET', `/api/seo/projects/${pid}`)).data.site.target.type, '', 'выбор CMS на шаге 1 не настраивает цель');
  await call('PUT', `/api/seo/projects/${pid}/site`, { cms: 'static' });
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/target`, { type: 'hook', settings: { transport: 'ssh', command: 'x; rm -rf /' } })).status, 400);
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/target`, { type: 'wp-plugin', settings: { transport: 'rest', restUrl: 'https://ampseo.ru/wp-json/amp-content/v1' } })).status, 400, 'REST без токена');
  res = await call('PUT', `/api/seo/projects/${pid}/target`, { type: 'wp-plugin', settings: { transport: 'rest', restUrl: 'https://ampseo.ru/wp-json/amp-content/v1', sectionSlug: 'poleznoe' }, secret: 'plugin-token-abcdefghijkl' });
  assert.equal(res.status, 200);
  assert.equal(res.data.hasSecret, true);
  assert.equal(res.data.label, 'WordPress · плагин AMP Content');
  assert.ok(!JSON.stringify((await call('GET', `/api/seo/projects/${pid}`)).data).includes('plugin-token-abcdefghijkl'));
  assert.equal((await call('GET', `/api/seo/projects/${pid}`)).data.site.articlesPath, '/poleznoe/');
  assert.equal((await call('GET', `/api/seo/projects/${pid}/publish-target`)).data.mode, 'http');
  assert.equal((await call('POST', `/api/seo/projects/${pid}/detect-target`)).status, 400, 'без SSH — 400');

  await call('PUT', `/api/seo/projects/${pid}/connections/ssh`, { settings: { host: '127.0.0.1', port: String(ssh.port), username: 'deploy', authType: 'key' }, secret: ssh.privateKey });
  for (const slug of ['a', 'b', 'c']) { mkdirSync(join(webRoot, 'blog', slug), { recursive: true }); writeFileSync(join(webRoot, 'blog', slug, 'index.html'), `<html><head><title>${slug}</title></head><body><main><h1>${slug}</h1><p>old</p></main></body></html>`); }
  res = await call('POST', `/api/seo/projects/${pid}/detect-target`);
  assert.equal(res.status, 200);
  assert.equal(res.data.cms, 'static');
  const pick = res.data.candidates.find((item) => item.recommended);
  assert.deepEqual(pick.settings, { dir: '/blog/', templateFrom: '/blog/a/index.html' });
  res = await call('PUT', `/api/seo/projects/${pid}/target`, { type: pick.type, settings: pick.settings, secret: null });
  assert.equal(res.data.hasSecret, false);
  res = await call('POST', `/api/seo/projects/${pid}/target/check`);
  assert.equal(res.data.status, 'connected');
  assert.match(res.data.note, /Каталог раздела найден/);
  writeFileSync(join(webRoot, 'wp-config.php'), '<?php');
  res = await call('POST', `/api/seo/projects/${pid}/target/check`);
  assert.equal(res.data.status, 'warning');
  assert.match(res.data.warning, /WordPress/);
  rmSync(join(webRoot, 'wp-config.php'));
});

test('документы в кабинете: правила плагина и контракт хука — HTML с таблицами, приёмник — файлом', async () => {
  let res = await call('GET', '/api/seo/wp-plugin/rules');
  assert.match(res.data, /<table>/);
  assert.match(res.data, /<h2>Как вернуть статьи в стандартные записи/);
  assert.ok(!res.data.includes('| ---'));
  res = await call('GET', '/api/seo/hook/contract');
  assert.match(res.data, /<h1>Контракт хука/);
  const file = await fetch(base + '/api/seo/hook/amp-receiver.php');
  assert.match(file.headers.get('content-disposition'), /amp-receiver\.php/);
  assert.match(await file.text(), /^<\?php/);
});

test('статья: публикация по SSH с remoteId/checksum, правка на сайте → не перезаписана, force — перезаписана', async () => {
  const pid = (await call('GET', '/api/state')).data.projects[0].id;
  await call('POST', `/api/seo/projects/${pid}/analysis`);
  await until(async () => (await call('GET', `/api/seo/projects/${pid}/analysis`)).data?.status === 'ready', 60_000);
  const [planned] = (await call('POST', `/api/seo/projects/${pid}/plan`, { count: 1 })).data;
  await until(async () => (await call('GET', `/api/seo/articles/${planned.id}`)).data.status === 'review');
  let res = await call('POST', `/api/seo/articles/${planned.id}/approve`, { when: 'now' });
  assert.equal(res.status, 200);
  const published = await until(async () => { const a = (await call('GET', `/api/seo/articles/${planned.id}`)).data; return a.status === 'published' || a.status === 'failed' ? a : null; });
  assert.equal(published.status, 'published', published.error);
  assert.equal(published.publishMode, 'ssh');
  assert.equal(published.targetType, 'static-dir');
  assert.equal(published.remoteId, `/blog/${published.slug}/index.html`);
  assert.equal(published.siteChanged, false);
  const file = join(webRoot, 'blog', published.slug, 'index.html');
  assert.match(readFileSync(file, 'utf8'), /<meta name="amp-id" content="/);

  res = await call('POST', `/api/seo/articles/${planned.id}/check-site`);
  assert.equal(res.data.siteChanged, false);
  writeFileSync(file, readFileSync(file, 'utf8').replace('<!--/amp:content-->', '<p>Правка редактора</p><!--/amp:content-->'));
  res = await call('POST', `/api/seo/articles/${planned.id}/check-site`);
  assert.equal(res.data.siteChanged, true);
  assert.ok(res.data.siteCheckedAt);

  assert.equal((await call('PUT', `/api/seo/articles/${planned.id}`, { lead: 'Новый лид из кабинета' })).status, 200, 'опубликованную можно править');
  res = await call('POST', `/api/seo/articles/${planned.id}/republish`, {});
  assert.equal(res.status, 202);
  const blocked = await until(async () => { const a = (await call('GET', `/api/seo/articles/${planned.id}`)).data; return a.status === 'failed' || (a.status === 'published' && a.lead) ? a : null; });
  assert.equal(blocked.status, 'failed');
  assert.equal(blocked.errorCode, 'site_changed');
  assert.equal(blocked.siteChanged, true);
  assert.match(readFileSync(file, 'utf8'), /Правка редактора/);

  res = await call('POST', `/api/seo/articles/${planned.id}/approve`, { when: 'now', force: true });
  assert.equal(res.status, 200);
  const done = await until(async () => { const a = (await call('GET', `/api/seo/articles/${planned.id}`)).data; return a.status === 'published' ? a : null; });
  assert.equal(done.siteChanged, false);
  assert.equal(done.remoteId, published.remoteId, 'та же запись, без дубля');
  assert.ok(!readFileSync(file, 'utf8').includes('Правка редактора'));
  assert.match(readFileSync(file, 'utf8'), /Новый лид из кабинета/);
  assert.equal((await call('POST', `/api/seo/articles/${planned.id}/approve`, { when: 'now', force: 'yes' })).status, 400);
});

test('палитра проекта и статьи, пожелания к картинкам копятся, ручной промпт на одну генерацию, текст не меняется', async () => {
  const pid = (await call('GET', '/api/state')).data.projects[0].id;
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/site`, { palette: { colors: ['#zzz'] } })).status, 400);
  let res = await call('PUT', `/api/seo/projects/${pid}/site`, { palette: { colors: ['#0a0a0a', '#1b1b1b'], accent: '#ff6600' } });
  assert.deepEqual(res.data.palette, { colors: ['#0a0a0a', '#1b1b1b'], accent: '#ff6600' });
  assert.equal(res.data.paletteIsDefault, false);
  const [planned] = (await call('POST', `/api/seo/projects/${pid}/plan`, { count: 1 })).data;
  let article = await until(async () => { const a = (await call('GET', `/api/seo/articles/${planned.id}`)).data; return a.status === 'review' ? a : null; });
  assert.match(article.imagePrompts.cover, /Палитра: #0a0a0a, #1b1b1b; акцентный цвет #ff6600/);
  const html = article.html;
  res = await call('POST', `/api/seo/articles/${planned.id}/regenerate`, { target: 'images', imageEdits: { add: ['септик в разрезе'], remove: ['люди'] },
    prompts: { cover: 'Ручной промпт обложки' }, palette: { colors: ['#123456'], accent: '#abcdef' } });
  assert.equal(res.status, 202);
  article = await until(async () => { const a = (await call('GET', `/api/seo/articles/${planned.id}`)).data; return a.status === 'review' ? a : null; });
  assert.equal(article.html, html, 'только картинки — текст не тронут');
  const last = article.history.at(-1);
  assert.equal(last.imagePrompts.cover, 'Ручной промпт обложки');
  assert.match(last.imagePrompts.hero, /Что должно быть: септик в разрезе/);
  assert.match(last.imagePrompts.hero, /Палитра: #123456; акцентный цвет #abcdef/);
  assert.deepEqual(article.paletteOverride, { colors: ['#123456'], accent: '#abcdef' });
  assert.notEqual(article.imagePrompts.cover, 'Ручной промпт обложки', 'ручной промпт — на одну генерацию');
  await call('POST', `/api/seo/articles/${planned.id}/regenerate`, { target: 'images', imageEdits: { change: ['ракурс сверху'] } });
  article = await until(async () => { const a = (await call('GET', `/api/seo/articles/${planned.id}`)).data; return a.status === 'review' ? a : null; });
  assert.deepEqual(article.imageSpec, { add: ['септик в разрезе'], remove: ['люди'], change: ['ракурс сверху'] });
  assert.match(article.imagePrompts.cover, /Чего НЕ должно быть: .*водяные знаки, лица крупным планом, люди\./);
  assert.ok(article.images.every((image) => image.generator === 'placeholder'));
  const svg = await (await fetch(base + article.images[0].url)).text();
  assert.ok(svg.includes('#123456'), 'палитра статьи в SVG-заглушке');
  assert.equal((await call('POST', `/api/seo/articles/${planned.id}/regenerate`, { target: 'text', imageEdits: { add: 'x' } })).status, 400);
});

test('Вордстат и Топвизор: настройки подключения и список проектов (в демо — без запросов)', async () => {
  const pid = (await call('GET', '/api/state')).data.projects[0].id;
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/connections/wordstat`, { settings: { folderId: 'bad id' }, secret: 'k' })).status, 400);
  let res = await call('PUT', `/api/seo/projects/${pid}/connections/wordstat`, { settings: { folderId: 'b1gabcdefghij', keyType: 'iam', regions: '225 213' }, secret: 'AQVN-secret' });
  assert.deepEqual(res.data.settings, { folderId: 'b1gabcdefghij', keyType: 'iam', regions: '225,213' });
  res = await call('PUT', `/api/seo/projects/${pid}/connections/topvisor`, { settings: { userId: '42', projectId: '5', regionIndexes: '3, 7' }, secret: 'tv-key' });
  assert.equal(res.data.settings.regionIndexes, '3,7');
  res = await call('POST', `/api/seo/projects/${pid}/connections/topvisor/projects`, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.projects, []);
});

test('расход ИИ: статья отдаёт токены и баланс, GET /api/settings/ai/usage (JSON и CSV), пакет токенов', async () => {
  const pid = (await call('GET', '/api/state')).data.projects[0].id;
  const [article] = (await call('GET', `/api/seo/projects/${pid}/articles`)).data;
  const full = (await call('GET', `/api/seo/articles/${article.id}`)).data;
  assert.deepEqual(Object.keys(full.tokens).sort(), ['images', 'text', 'totalTokens']);
  assert.equal(full.balance, null);
  const today = new Date().toISOString().slice(0, 10);
  let res = await call('PUT', '/api/settings/ai', { tokenPackage: 5_000_000, periodStart: today });
  assert.equal(res.data.balance.estimated, true);
  assert.equal(res.data.balance.remaining, 5_000_000 - res.data.balance.spentTokens);
  res = await call('GET', `/api/settings/ai/usage?from=${today}&to=${today}&projectId=${pid}`);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.data.totals).sort(), ['images', 'requests', 'tokensIn', 'tokensOut']);
  assert.ok(Array.isArray(res.data.days) && Array.isArray(res.data.projects));
  assert.equal(res.data.balance.tokenPackage, 5_000_000);
  assert.equal((await call('GET', '/api/settings/ai/usage?from=2026-13-01')).status, 400);
  const csv = await fetch(`${base}/api/settings/ai/usage?from=${today}&to=${today}&format=csv`);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(await csv.text(), /Итого/);
  assert.equal((await call('GET', `/api/seo/articles/${article.id}`)).data.balance.tokenPackage, 5_000_000);
});

test('цель WP: настройки (WP-CLI, картинки) сохраняются и не сбрасываются сохранением сайта целиком; newSlug', async () => {
  const pid = (await call('GET', '/api/state')).data.projects[0].id;
  let res = await call('PUT', `/api/seo/projects/${pid}/target`, { type: 'wp-posts', settings: { wp: '/home/c108966/bin/wp', featured: 'hero', heroInContent: 'yes' } });
  assert.deepEqual(res.data.settings, { wp: '/home/c108966/bin/wp', featured: 'hero', heroInContent: 'yes' });
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/target`, { type: 'wp-posts', settings: { featured: 'both' } })).status, 400);
  await call('PUT', `/api/seo/projects/${pid}/target`, { type: 'wp-posts', settings: { wp: '/home/c108966/bin/wp', featured: 'hero', heroInContent: 'yes' } });
  await call('PUT', `/api/seo/projects/${pid}/site`, { palette: null });
  const site = (await call('GET', `/api/seo/projects/${pid}`)).data.site;
  res = await call('PUT', `/api/seo/projects/${pid}/site`, { ...site, enabled: false });
  assert.equal(res.status, 200);
  const after = (await call('GET', `/api/seo/projects/${pid}`)).data.site;
  assert.deepEqual(after.target.settings, { wp: '/home/c108966/bin/wp', featured: 'hero', heroInContent: 'yes' });
  assert.equal(after.paletteIsDefault, true, 'эхо сайта не сохраняет действующую палитру как свою');
  const [planned] = (await call('POST', `/api/seo/projects/${pid}/plan`, { count: 1 })).data;
  const review = await until(async () => { const a = (await call('GET', `/api/seo/articles/${planned.id}`)).data; return a.status === 'review' ? a : null; });
  res = await call('POST', `/api/seo/articles/${planned.id}/approve`, { when: 'slot', newSlug: true });
  assert.equal(res.status, 200);
  assert.equal(res.data.slug, `${review.slug}-2`);
  await call('PUT', `/api/seo/projects/${pid}/target`, { type: 'static-dir', settings: { dir: '/blog/' } });
});
