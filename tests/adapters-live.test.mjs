// Адаптеры целей публикации на тестовом SSH-сервере (tests/helpers/ssh-server.mjs) и локальных HTTP-приёмниках.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '../app/seo/detect.mjs';
import { extractRegion, pingTarget, publishArticle, SiteChangedError, siteState } from '../app/seo/publish.mjs';
import { checksum, verify } from '../app/seo/targets.mjs';
import { startSshServer } from './helpers/ssh-server.mjs';

let server;
const pingNote = async (options) => (await pingTarget(options)).note;
const home = mkdtempSync(join(tmpdir(), 'amp-home-'));
const fakeWp = join(import.meta.dirname, 'helpers', 'fake-wp.mjs');
const receiver = join(import.meta.dirname, '..', 'integrations', 'hook', 'amp-receiver.php');
const ssh = () => ({ settings: { host: '127.0.0.1', port: server.port, username: 'deploy', authType: 'key' }, secret: server.privateKey });
const article = { projectId: 'p', id: 'art-1', revision: 1, title: 'Как выбрать септик', slug: 'kak-vybrat-septik', metaTitle: 'Септик', metaDescription: 'Описание', lead: 'Лид',
  html: '<p>Текст статьи</p>', keywords: ['септик'], links: [], clusterName: 'септики' };
const images = [{ role: 'cover', type: 'image/jpeg', bytes: Buffer.from([255, 216, 1]) }, { role: 'hero', type: 'image/jpeg', bytes: Buffer.from([255, 216, 2]) }];
// HTTP к локальным приёмникам: guardedRequest запрещает localhost, поэтому в тестах — свой транспорт через fetch.
const localHttp = (port) => async ({ method, url, headers, body }) => {
  const target = new URL(url);
  const response = await fetch(`http://127.0.0.1:${port}${target.pathname}${target.search}`, { method, headers, body });
  return { status: response.status, text: await response.text() };
};

test.before(async () => { server = await startSshServer({ home }); });
test.after(() => server?.close());

test('static-dir: шаблон со статьи-образца, checksum, правка на сайте блокирует перезапись, force — перезаписывает', async () => {
  const root = mkdtempSync(join(tmpdir(), 'amp-static-'));
  mkdirSync(join(root, 'stati', 'old'), { recursive: true });
  writeFileSync(join(root, 'stati', 'old', 'index.html'), '<html><head><title>Old</title></head><body><nav>Меню сайта</nav><main><h1>Old</h1><p>old</p></main></body></html>');
  const site = { domain: 'a.ru', articlesPath: '/stati/', webRoot: root, target: { type: 'static-dir', settings: { dir: '/stati/', templateFrom: '/stati/old/index.html' } } };
  const first = await publishArticle({ article, site, images, ssh: ssh(), dataDir: root });
  assert.equal(first.mode, 'ssh');
  assert.equal(first.url, 'https://a.ru/stati/kak-vybrat-septik/');
  assert.equal(first.remoteId, '/stati/kak-vybrat-septik/index.html');
  const page = readFileSync(join(root, 'stati', 'kak-vybrat-septik', 'index.html'), 'utf8');
  assert.match(page, /<nav>Меню сайта<\/nav>/);
  assert.match(page, /<title>Септик<\/title>/);
  assert.equal(first.checksum, checksum(extractRegion(page)));
  const published = { ...article, remoteId: first.remoteId, checksum: first.checksum };
  assert.deepEqual(await siteState({ site, ssh: ssh(), article: published }), { exists: true, changed: false });
  const again = await publishArticle({ article: { ...published, html: '<p>Обновлено сервисом</p>' }, site, images, ssh: ssh(), dataDir: root });
  assert.equal(again.remoteId, first.remoteId);
  // Редактор правит текст на сайте
  const file = join(root, 'stati', 'kak-vybrat-septik', 'index.html');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Обновлено сервисом', 'Поправил редактор'));
  const stored = { ...article, remoteId: again.remoteId, checksum: again.checksum };
  assert.deepEqual(await siteState({ site, ssh: ssh(), article: stored }), { exists: true, changed: true });
  await assert.rejects(publishArticle({ article: { ...stored, html: '<p>Новая версия</p>' }, site, images, ssh: ssh(), dataDir: root }), (error) => error instanceof SiteChangedError && error.code === 'site_changed');
  assert.match(readFileSync(file, 'utf8'), /Поправил редактор/, 'правка редактора не перезаписана');
  await publishArticle({ article: { ...stored, html: '<p>Новая версия</p>' }, site, images, ssh: ssh(), dataDir: root, force: true });
  assert.match(readFileSync(file, 'utf8'), /Новая версия/);
  assert.match(await pingNote({ site, ssh: ssh() }), /Каталог раздела найден/);
  writeFileSync(join(root, 'wp-config.php'), '<?php');
  assert.match((await pingTarget({ site, ssh: ssh() })).warning, /WordPress/);
});

test('hook по SSH: amp-receiver.php — stdin JSON, обновление без дубля, status видит правку', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amp-hook-'));
  copyFileSync(receiver, join(dir, 'amp-receiver.php'));
  const site = { domain: 'a.ru', articlesPath: '/blog/', webRoot: '', target: { type: 'hook', settings: { transport: 'ssh', command: `php ${dir}/amp-receiver.php` } } };
  assert.equal(await pingNote({ site, ssh: ssh() }), 'Хук отвечает.');
  const first = await publishArticle({ article, site, images, ssh: ssh(), dataDir: dir });
  assert.equal(first.mode, 'ssh');
  assert.equal(first.remoteId, 'kak-vybrat-septik');
  assert.equal(first.updated, false);
  assert.equal(first.url, 'https://a.ru/blog/kak-vybrat-septik/', 'путь от приёмника дополнен доменом сайта');
  assert.ok(existsSync(join(dir, 'blog', 'kak-vybrat-septik', 'cover.jpg')));
  const second = await publishArticle({ article: { ...article, remoteId: first.remoteId, checksum: first.checksum, html: '<p>v2</p>' }, site, images, ssh: ssh(), dataDir: dir });
  assert.equal(second.updated, true);
  assert.equal(Object.keys(JSON.parse(readFileSync(join(dir, 'blog', '.amp-index.json'), 'utf8'))).length, 1, 'дубль не создан');
  // PHP-checksum приёмника совпадает с checksum сервиса (hero + content)
  assert.equal(second.checksum, checksum(extractRegion(readFileSync(join(dir, 'blog', 'kak-vybrat-septik', 'index.html'), 'utf8'))));
  const page = join(dir, 'blog', 'kak-vybrat-septik', 'index.html');
  writeFileSync(page, readFileSync(page, 'utf8').replace('<p>v2</p>', '<p>v2 + правка</p>'));
  assert.equal((await siteState({ site, ssh: ssh(), article: { ...article, remoteId: second.remoteId, checksum: second.checksum } })).changed, true);
  // Код из данных не исполняется
  const evil = { ...article, id: 'art-2', slug: 'evil', title: '$(touch /tmp/amp-hook-pwned)', html: '<p>`touch /tmp/amp-hook-pwned2`</p>' };
  await publishArticle({ article: evil, site, images: [], ssh: ssh(), dataDir: dir });
  assert.ok(!existsSync('/tmp/amp-hook-pwned') && !existsSync('/tmp/amp-hook-pwned2'));
});

test('hook по HTTP: amp-receiver.php под php -S, подпись HMAC, неверный секрет отклоняется, localhost без подмены транспорта запрещён', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amp-hook-http-'));
  copyFileSync(receiver, join(dir, 'amp-receiver.php'));
  const port = 4900 + Math.floor(Math.random() * 90);
  const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', dir], { env: { ...process.env, AMP_HOOK_SECRET: 'hook-secret-0123456789' }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i += 1) { if (await fetch(`http://127.0.0.1:${port}/amp-receiver.php`).then(() => true, () => false)) break; await new Promise((r) => setTimeout(r, 100)); }
    const site = { domain: 'a.ru', articlesPath: '/blog/', webRoot: '', target: { type: 'hook', settings: { transport: 'http', url: 'https://a.ru/amp-receiver.php' } } };
    const http = localHttp(port);
    assert.equal(await pingNote({ site, secret: 'hook-secret-0123456789', http }), 'Хук отвечает.');
    const result = await publishArticle({ article, site, images, secret: 'hook-secret-0123456789', http, dataDir: dir });
    assert.equal(result.mode, 'http');
    assert.equal(result.remoteId, 'kak-vybrat-septik');
    assert.ok(existsSync(join(dir, 'blog', 'kak-vybrat-septik', 'index.html')));
    await assert.rejects(publishArticle({ article, site, images, secret: 'wrong-secret-0123456789', http, dataDir: dir }), /отклонил подпись/);
    let last;
    await pingTarget({ site, secret: 'hook-secret-0123456789', http: async (request) => { last = request; return http(request); } });
    assert.equal((await http(last)).status, 401, 'повтор запроса с тем же nonce отклонён');
    await assert.rejects(pingTarget({ site: { ...site, target: { type: 'hook', settings: { transport: 'http', url: `https://localhost:${port}/amp-receiver.php` } } }, secret: 'hook-secret-0123456789' }), /порты|служебный/);
  } finally { php.kill(); }
});

test('wp-plugin по REST: подпись проверяется, статус и обновление по ampId', async () => {
  const store = new Map();
  const requests = [];
  const nonces = new Set();
  const receiverServer = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; }).on('end', () => {
      const route = req.url.replace('/wp-json/amp-content/v1', '');
      requests.push(route);
      const parts = { timestamp: req.headers['x-amp-timestamp'], nonce: req.headers['x-amp-nonce'], method: req.method, route, body };
      if (!verify('plugin-token-0123456789', parts, req.headers['x-amp-signature']) || nonces.has(parts.nonce)) { res.writeHead(401); return res.end('{"code":"amp_bad_signature"}'); }
      nonces.add(parts.nonce);
      res.setHeader('Content-Type', 'application/json');
      if (route === '/ping') return res.end(JSON.stringify({ ok: true, version: '1.0.0' }));
      if (req.method === 'GET') { const item = store.get(route.split('/')[2]); res.writeHead(item ? 200 : 404); return res.end(JSON.stringify(item ? { exists: true, id: item.id, checksum: checksum(item.content) } : { exists: false })); }
      const data = JSON.parse(body);
      const created = !store.has(data.ampId);
      const item = store.get(data.ampId) || { id: 50 + store.size };
      Object.assign(item, { content: data.content, hasCover: Boolean(data.images.cover?.data) });
      store.set(data.ampId, item);
      res.end(JSON.stringify({ id: item.id, url: `https://a.ru/stati/${data.slug}/`, checksum: checksum(data.content), created }));
    });
  });
  await new Promise((resolve) => receiverServer.listen(0, '127.0.0.1', resolve));
  try {
    const site = { domain: 'a.ru', articlesPath: '/stati/', webRoot: '', target: { type: 'wp-plugin', settings: { transport: 'rest', restUrl: 'https://a.ru/wp-json/amp-content/v1' } } };
    const http = localHttp(receiverServer.address().port);
    const secret = 'plugin-token-0123456789';
    assert.match(await pingNote({ site, secret, http }), /AMP Content 1.0.0/);
    const first = await publishArticle({ article, site, images, secret, http, dataDir: home });
    assert.deepEqual([first.mode, first.remoteId, first.updated], ['http', 'wp:50', false]);
    assert.equal(store.get('art-1').hasCover, true, 'картинки уходят base64');
    const second = await publishArticle({ article: { ...article, remoteId: first.remoteId, checksum: first.checksum }, site, images, secret, http, dataDir: home });
    assert.deepEqual([second.remoteId, second.updated], ['wp:50', true]);
    assert.ok(requests.includes('/articles/art-1'), 'перед обновлением сверяется статус');
    store.get('art-1').content = '<p>правка в WordPress</p>';
    await assert.rejects(publishArticle({ article: { ...article, remoteId: second.remoteId, checksum: second.checksum }, site, images, secret, http, dataDir: home }), SiteChangedError);
    await assert.rejects(pingTarget({ site, secret: 'bad-token-000000000000', http }), /отклонил подпись/);
  } finally { receiverServer.close(); }
});

test('wp-plugin через WP-CLI и wp-cpt-existing: amp_id в мета, обновление той же записи, таксономия', async () => {
  const root = mkdtempSync(join(tmpdir(), 'amp-wp-'));
  writeFileSync(join(root, 'wp-config.php'), '<?php');
  const plugin = { domain: 'a.ru', articlesPath: '/stati/', webRoot: root, target: { type: 'wp-plugin', settings: { transport: 'cli', wp: fakeWp } } };
  assert.match(await pingNote({ site: plugin, ssh: ssh() }), /AMP Content/);
  const first = await publishArticle({ article, site: plugin, images, ssh: ssh(), dataDir: root });
  const second = await publishArticle({ article: { ...article, remoteId: first.remoteId, checksum: first.checksum, title: 'Новый' }, site: plugin, images, ssh: ssh(), dataDir: root });
  assert.equal(first.remoteId, second.remoteId);
  assert.equal(second.updated, true);
  let state = JSON.parse(readFileSync(join(root, 'wp-state.json'), 'utf8'));
  assert.equal(Object.keys(state.posts).length, 1);
  assert.deepEqual(Object.values(state.posts)[0].images, { cover: true, hero: true }, 'картинки переданы файлами');

  const cpt = { domain: 'a.ru', articlesPath: '/poleznoe/', webRoot: root, target: { type: 'wp-cpt-existing', settings: { postType: 'service', taxonomy: 'service_cat', term: 'septiki', wp: fakeWp } } };
  assert.match(await pingNote({ site: cpt, ssh: ssh() }), /WordPress 6.7/);
  await assert.rejects(pingTarget({ site: { ...cpt, target: { ...cpt.target, settings: { ...cpt.target.settings, postType: 'nope' } } }, ssh: ssh() }), /не найден/);
  const other = { ...article, id: 'art-cpt' };
  const a = await publishArticle({ article: other, site: cpt, images, ssh: ssh(), dataDir: root });
  const b = await publishArticle({ article: { ...other, remoteId: a.remoteId, checksum: a.checksum }, site: cpt, images, ssh: ssh(), dataDir: root });
  assert.equal(a.remoteId, b.remoteId);
  state = JSON.parse(readFileSync(join(root, 'wp-state.json'), 'utf8'));
  const post = state.posts[a.remoteId.slice(3)];
  assert.equal(post.type, 'service');
  assert.equal(post.meta.amp_id, 'art-cpt');
  assert.equal(post.meta.amp_source, 'amp-content');
  assert.equal(post.meta.rank_math_description, 'Описание');
  assert.equal(post.terms.service_cat, 'septiki');
  // Поиск по amp_id, даже если remoteId потерян
  const c = await publishArticle({ article: other, site: cpt, images, ssh: ssh(), dataDir: root });
  assert.equal(c.remoteId, a.remoteId);
  // wp-posts с рубрикой
  const posts = await publishArticle({ article: { ...article, id: 'art-post' }, site: { ...cpt, target: { type: 'wp-posts', settings: { category: 'blog', wp: fakeWp } } }, images, ssh: ssh(), dataDir: root });
  assert.equal(JSON.parse(readFileSync(join(root, 'wp-state.json'), 'utf8')).posts[posts.remoteId.slice(3)].category, 'blog');
});

test('modx-parent: поиск по ID ресурса, checksum содержимого, status', async () => {
  const root = mkdtempSync(join(tmpdir(), 'amp-modx-'));
  mkdirSync(join(root, 'core/model/modx'), { recursive: true });
  writeFileSync(join(root, 'core/model/modx/modx.class.php'), `<?php
class FakeCache { function refresh() {} }
class FakeResource { public $f = array(); function __construct($f = array()) { $this->f = $f; }
  function fromArray($a) { $this->f = array_merge($this->f, $a); } function set($k, $v) { $this->f[$k] = $v; }
  function get($k) { return $this->f[$k] ?? null; } function setTVValue($k, $v) { $this->f['tv_' . $k] = $v; $this->save(); }
  function save() { $file = MODX_CORE_PATH . '../store.json'; $all = is_file($file) ? json_decode(file_get_contents($file), true) : array();
    $this->f['id'] = $this->f['id'] ?? 40 + count($all); $all[$this->f['id']] = $this->f; file_put_contents($file, json_encode($all)); return true; } }
class modX { public $cacheManager; function __construct() { $this->cacheManager = new FakeCache(); } function initialize($c) {}
  function getObject($c, $w) { $file = MODX_CORE_PATH . '../store.json'; foreach ((is_file($file) ? json_decode(file_get_contents($file), true) : array()) as $r) {
    if (isset($w['id']) && $r['id'] === $w['id']) return new FakeResource($r);
    if (isset($w['alias']) && $r['alias'] === $w['alias'] && $r['parent'] === $w['parent']) return new FakeResource($r); } return null; }
  function newObject($c) { return new FakeResource(); } function makeUrl($id, $a, $b, $s) { return 'https://a.ru/stati/' . $id . '.html'; } }
`);
  const site = { domain: 'a.ru', articlesPath: '/stati/', webRoot: root, target: { type: 'modx-parent', settings: { parentId: '7', templateId: '3' } } };
  assert.equal(await pingNote({ site, ssh: ssh() }), 'MODX отвечает.');
  const first = await publishArticle({ article, site, images, ssh: ssh(), dataDir: root });
  assert.equal(first.remoteId, 'modx:40');
  // Ресурс переименовали (alias сменился) — находим по ID, дубль не создаём
  const storeFile = join(root, 'store.json');
  const store = JSON.parse(readFileSync(storeFile, 'utf8'));
  store[40].alias = 'pereimenovan';
  writeFileSync(storeFile, JSON.stringify(store));
  const second = await publishArticle({ article: { ...article, remoteId: first.remoteId, checksum: first.checksum }, site, images, ssh: ssh(), dataDir: root });
  assert.equal(second.remoteId, 'modx:40');
  assert.equal(second.updated, true);
  const saved = JSON.parse(readFileSync(storeFile, 'utf8'));
  assert.equal(Object.keys(saved).length, 1);
  assert.equal(saved[40].tv_amp_id, 'art-1');
  assert.equal(second.checksum, checksum(saved[40].content));
  saved[40].content += '<p>правка в MODX</p>';
  writeFileSync(storeFile, JSON.stringify(saved));
  assert.equal((await siteState({ site, ssh: ssh(), article: { ...article, remoteId: second.remoteId, checksum: second.checksum } })).changed, true);
});

test('автоопределение: WordPress (post занят новостями → рекомендуем отдельный раздел) и статический сайт', async () => {
  const root = mkdtempSync(join(tmpdir(), 'amp-detect-wp-'));
  writeFileSync(join(root, 'wp-config.php'), '<?php');
  writeFileSync(join(root, 'index.php'), '<?php');
  writeFileSync(join(root, 'wp-state.json'), JSON.stringify({ next: 30, plugin: '', types: [{ name: 'post', label: 'Записи' }, { name: 'page', label: 'Страницы' }],
    categories: [{ name: 'Новости компании', slug: 'news', count: 12 }], posts: { 1: { id: '1', type: 'post', slug: 'a', meta: {}, terms: {} }, 2: { id: '2', type: 'post', slug: 'b', meta: {}, terms: {} } } }));
  writeFileSync(join(root, 'sitemap.xml'), '<urlset><url><loc>https://a.ru/stati/1/</loc></url><url><loc>https://a.ru/stati/2/</loc></url><url><loc>https://a.ru/stati/3/</loc></url></urlset>');
  const wp = await detectTarget({ site: { domain: 'a.ru', webRoot: root, articlesPath: '/blog/', target: { type: '', settings: { wp: fakeWp } } }, ssh: ssh() });
  assert.equal(wp.cms, 'wordpress');
  assert.deepEqual(wp.postTypes, [{ name: 'post', label: 'Записи', count: 2 }]);
  const recommended = wp.candidates.find((item) => item.recommended);
  assert.equal(recommended.type, 'wp-plugin');
  assert.equal(recommended.settings.sectionSlug, 'stati');
  assert.ok(wp.candidates.find((item) => item.type === 'wp-posts').why.some((line) => /занят/.test(line)));
  assert.deepEqual(wp.sitemapSections, [{ path: '/stati/', count: 3 }]);

  const stat = mkdtempSync(join(tmpdir(), 'amp-detect-static-'));
  writeFileSync(join(stat, 'index.html'), '<h1>Главная</h1>');
  for (const slug of ['a', 'b', 'c']) { mkdirSync(join(stat, 'blog', slug), { recursive: true }); writeFileSync(join(stat, 'blog', slug, 'index.html'), '<article>x</article>'); }
  const found = await detectTarget({ site: { domain: 'a.ru', webRoot: stat, articlesPath: '/blog/', target: { type: '', settings: {} } }, ssh: ssh() });
  assert.equal(found.cms, 'static');
  assert.deepEqual(found.candidates[0].settings, { dir: '/blog/', templateFrom: '/blog/a/index.html' });
  assert.equal(found.candidates[0].recommended, true);
  assert.equal(found.candidates.at(-1).type, 'hook');
});

test('wp-posts: изображение записи по настройке, hero в начале статьи, повтор без дублей картинок, адрес из WP, проверка home', async () => {
  const root = mkdtempSync(join(tmpdir(), 'amp-wpimg-'));
  writeFileSync(join(root, 'wp-config.php'), '<?php');
  const site = { domain: 'a.ru', articlesPath: '/blog/', webRoot: root, target: { type: 'wp-posts', settings: { wp: fakeWp, featured: 'hero', heroInContent: 'yes' } } };
  const art = { ...article, id: 'art-img', slug: 'kartinki' };
  const first = await publishArticle({ article: art, site, images, ssh: ssh(), dataDir: root });
  assert.equal(first.url, 'https://a.ru/kartinki/');
  let state = JSON.parse(readFileSync(join(root, 'wp-state.json'), 'utf8'));
  const post = state.posts[first.remoteId.slice(3)];
  assert.match(post.content, /^<p class="amp-hero"><img src="https:\/\/a\.ru\/wp-content\/uploads\/hero\.jpg"/);
  assert.equal(state.media[post.thumbnail].file, 'hero.jpg', 'featured — картинка главного экрана');
  const mediaBefore = Object.keys(state.media).length;
  await publishArticle({ article: { ...art, remoteId: first.remoteId, checksum: first.checksum }, site, images, ssh: ssh(), dataDir: root });
  state = JSON.parse(readFileSync(join(root, 'wp-state.json'), 'utf8'));
  assert.equal(Object.keys(state.media).length, mediaBefore, 'повторная публикация не грузит те же картинки');
  // Не ставить featured, hero не вставлять
  const plain = await publishArticle({ article: { ...art, id: 'art-plain', slug: 'bez' }, site: { ...site, target: { type: 'wp-posts', settings: { wp: fakeWp, featured: 'none' } } }, images, ssh: ssh(), dataDir: root });
  state = JSON.parse(readFileSync(join(root, 'wp-state.json'), 'utf8'));
  assert.equal(state.posts[plain.remoteId.slice(3)].thumbnail, undefined);
  assert.equal(state.posts[plain.remoteId.slice(3)].content, '<p>Текст статьи</p>');
  // Проверка связи: home WordPress не совпадает с доменом проекта
  assert.equal((await pingTarget({ site, ssh: ssh() })).warning, undefined);
  state.home = 'https://old-copy.ru';
  writeFileSync(join(root, 'wp-state.json'), JSON.stringify(state));
  assert.match((await pingTarget({ site, ssh: ssh() })).warning, /old-copy\.ru.*a\.ru/);
});
