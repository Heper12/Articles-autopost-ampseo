import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishArticle } from '../app/seo/publish.mjs';
import { cdRoot, exec, listOrRead, withSsh, writeWithBackup } from '../app/seo/ssh.mjs';
import { startSshServer } from './helpers/ssh-server.mjs';

let server;
const home = mkdtempSync(join(tmpdir(), 'seo-home-'));
const root = mkdtempSync(join(tmpdir(), 'seo-site-'));
const settings = () => ({ host: '127.0.0.1', port: server.port, username: 'deploy', authType: 'key' });
const files = (dir) => existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String) : [];
test.before(async () => {
  server = await startSshServer({ home });
  writeFileSync(join(root, 'index.html'), '<h1>Главная</h1>');
  writeFileSync(join(root, 'sitemap.xml'), '<?xml version="1.0"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://a.ru/</loc></url>\n</urlset>\n');
  mkdirSync(join(root, 'blog'));
  symlinkSync('/etc', join(root, 'escape'));
});
test.after(() => server?.close());

test('SSH: exec с таймаутом и ограничением вывода, вход по паролю', async () => {
  const result = await withSsh(settings(), server.privateKey, (client) => exec(client, cdRoot(root, 'pwd; echo ошибка >&2; exit 3')));
  assert.equal(result.stdout.trim(), root);
  assert.equal(result.stderr.trim(), 'ошибка');
  assert.equal(result.code, 3);
  const long = await withSsh(settings(), server.privateKey, (client) => exec(client, 'head -c 200000 /dev/zero | tr "\\0" a'));
  assert.equal(long.stdout.length, 64 * 1024);
  assert.equal(long.truncated, true);
  const slow = await withSsh(settings(), server.privateKey, (client) => exec(client, 'sleep 5', { timeout: 300 }));
  assert.equal(slow.timedOut, true);
  const viaPassword = await withSsh({ ...settings(), authType: 'password' }, 'secret-pass', (client) => exec(client, 'echo ok'));
  assert.equal(viaPassword.stdout.trim(), 'ok');
  await assert.rejects(withSsh({ ...settings(), authType: 'password' }, 'wrong', () => {}), /не принял/);
});

test('SSH: список, чтение, запись с бэкапом ВНЕ корня сайта, защита от выхода из корня', async () => {
  await withSsh(settings(), server.privateKey, async (client) => {
    const list = await listOrRead(client, root, '');
    assert.ok(list.entries.some((item) => item.name === 'blog' && item.type === 'dir'));
    assert.equal((await listOrRead(client, root, 'index.html')).content, '<h1>Главная</h1>');
    const saved = await writeWithBackup(client, root, 'index.html', '<h1>Новая</h1>');
    assert.ok(saved.backup.startsWith(join(home, '.amp-content', 'backups') + '/'), saved.backup);
    assert.ok(saved.backup.endsWith('/index.html'));
    assert.ok(!saved.backup.startsWith(root));
    assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<h1>Новая</h1>');
    assert.equal(readFileSync(saved.backup, 'utf8'), '<h1>Главная</h1>');
    assert.ok(!files(root).some((name) => /amp-bak|\.amp-content/.test(name)), 'в корне сайта нет бэкапов');
    await assert.rejects(listOrRead(client, root, '../'), /корня/);
    await assert.rejects(listOrRead(client, root, '/etc'), /корня/);
    await assert.rejects(listOrRead(client, root, 'escape'), /за пределы/);
    await assert.rejects(writeWithBackup(client, root, 'escape/passwd', 'x'), /за пределы/);
  });
});

const article = { projectId: 'p', title: 'Тестовая статья', slug: 'testovaya-statya', metaTitle: 'М', metaDescription: 'Д', lead: 'Л', html: '<p>Текст</p>' };

test('публикация static по SSH: файлы, sitemap.xml (бэкап вне корня), повтор без дублей', async () => {
  const site = { domain: 'a.ru', articlesPath: '/blog/', cms: 'static', webRoot: root };
  const images = [{ role: 'cover', type: 'image/svg+xml', bytes: Buffer.from('<svg/>') }, { role: 'hero', type: 'image/jpeg', bytes: Buffer.from([1, 2]) }];
  const ssh = { settings: settings(), secret: server.privateKey };
  const result = await publishArticle({ article, site, project: { name: 'А' }, images, ssh, dataDir: root });
  assert.equal(result.mode, 'ssh');
  assert.equal(result.url, 'https://a.ru/blog/testovaya-statya/');
  assert.deepEqual(readdirSync(join(root, 'blog', 'testovaya-statya')).sort(), ['cover.svg', 'hero.jpg', 'index.html']);
  await publishArticle({ article, site, project: { name: 'А' }, images, ssh, dataDir: root });
  const sitemap = readFileSync(join(root, 'sitemap.xml'), 'utf8');
  assert.equal(sitemap.match(/testovaya-statya/g).length, 1, 'URL в sitemap один раз');
  assert.ok(!files(root).some((name) => name.includes('amp-bak')));
  assert.ok(files(join(home, '.amp-content', 'backups')).some((name) => name.endsWith('sitemap.xml')));
  assert.ok(!existsSync(join(root, 'published')), 'реальная публикация не пишет dry-run');
});

test('публикация MODX: данные через base64-аргумент без интерполяции, повтор обновляет ресурс, скрипт вне корня и удаляется', async () => {
  const modxRoot = mkdtempSync(join(tmpdir(), 'seo-modx-'));
  mkdirSync(join(modxRoot, 'core/model/modx'), { recursive: true });
  // Заглушка MODX: ресурсы хранятся в store.json (поиск по alias+parent — для проверки идемпотентности)
  writeFileSync(join(modxRoot, 'core/model/modx/modx.class.php'), `<?php
class FakeCache { function refresh() {} }
class FakeResource { public $f = array(); function __construct($f = array()) { $this->f = $f; }
  function fromArray($a) { $this->f = array_merge($this->f, $a); } function set($k, $v) { $this->f[$k] = $v; }
  function get($k) { return $k === 'id' ? ($this->f['id'] ?? 42) : ($this->f[$k] ?? null); } function setTVValue($k, $v) { $this->f['tv_' . $k] = $v; }
  function save() { $file = MODX_CORE_PATH . '../store.json'; $all = is_file($file) ? json_decode(file_get_contents($file), true) : array();
    $this->f['id'] = $this->f['id'] ?? 40 + count($all); $all[$this->f['id']] = $this->f; file_put_contents($file, json_encode($all)); return true; } }
class modX { public $cacheManager; function __construct() { $this->cacheManager = new FakeCache(); } function initialize($c) {}
  function getObject($c, $w) { $file = MODX_CORE_PATH . '../store.json'; foreach ((is_file($file) ? json_decode(file_get_contents($file), true) : array()) as $r)
    if ($r['alias'] === $w['alias'] && $r['parent'] === $w['parent']) return new FakeResource($r); return null; }
  function newObject($c) { return new FakeResource(); } function makeUrl($id, $a, $b, $s) { return 'https://a.ru/blog/' . $id . '.html'; } }
`);
  const evil = { ...article, title: 'Статья {${system("touch /tmp/seo-pwned")}} $(touch /tmp/seo-pwned2) \'кавычка\'', slug: 'modx-statya' };
  const site = { domain: 'a.ru', articlesPath: '/blog/', cms: 'modx', webRoot: modxRoot };
  const images = [{ role: 'cover', type: 'image/svg+xml', bytes: Buffer.from('<svg/>') }];
  const ssh = { settings: { ...settings(), parentId: '7', templateId: '3' }, secret: server.privateKey };
  const first = await publishArticle({ article: evil, site, images, ssh, dataDir: modxRoot });
  assert.equal(first.mode, 'ssh');
  assert.equal(first.updated, false);
  const second = await publishArticle({ article: { ...evil, lead: 'Обновлённый лид' }, site, images, ssh, dataDir: modxRoot });
  assert.equal(second.updated, true);
  assert.equal(second.path, first.path);
  const store = Object.values(JSON.parse(readFileSync(join(modxRoot, 'store.json'), 'utf8')));
  assert.equal(store.length, 1, 'дубль не создан');
  assert.equal(store[0].pagetitle, evil.title);
  assert.equal(store[0].introtext, 'Обновлённый лид');
  assert.equal(store[0].parent, 7);
  assert.equal(store[0].template, 3);
  assert.ok(!existsSync('/tmp/seo-pwned') && !existsSync('/tmp/seo-pwned2'), 'код из данных не выполнился');
  assert.ok(readdirSync(join(modxRoot, 'assets/images/blog')).some((name) => /^modx-statya-cover-[0-9a-f]{8}\.svg$/.test(name)), 'картинка с хешем в имени');
  assert.ok(!files(modxRoot).some((name) => /publish\.php|amp-publish/.test(name)), 'скрипт не лежал в корне');
  assert.deepEqual(files(join(home, '.amp-content', 'tmp')).filter((name) => name.endsWith('publish.php')), [], 'временный скрипт удалён');
});

test('публикация WordPress: значения только --ключ=значение, повтор обновляет запись по slug', async () => {
  const wpRoot = mkdtempSync(join(tmpdir(), 'seo-wp-'));
  const wp = join(wpRoot, 'fake-wp.sh');
  writeFileSync(wp, `#!/bin/bash\n[[ $1 == --path=* ]] && shift\necho "$@" >> ${wpRoot}/calls.log\ncase "$1 $2" in\n` +
    `  "post list") [ -f ${wpRoot}/created ] && echo 15;;\n  "post create") touch ${wpRoot}/created; echo 15;;\n  "post update") echo "Success";;\n` +
    `  "post get") echo https://a.ru/?p=15;;\n  "media import") echo 16;;\nesac\n`, { mode: 0o755 });
  const post = { ...article, id: 'art-wp', title: "Статья с 'кавычкой'", slug: 'wp-statya', metaDescription: '--porcelain начинается с дефисов' };
  const site = { domain: 'a.ru', articlesPath: '/blog/', cms: 'wordpress', webRoot: wpRoot };
  const images = [{ role: 'cover', type: 'image/jpeg', bytes: Buffer.from([1]) }];
  const ssh = { settings: { ...settings(), wp }, secret: server.privateKey };
  const first = await publishArticle({ article: post, site, images, ssh, dataDir: wpRoot });
  assert.deepEqual({ ...first, checksum: undefined }, { mode: 'ssh', url: 'https://a.ru/blog/wp-statya/', path: 'wp:15', remoteId: 'wp:15', updated: false, checksum: undefined });
  const second = await publishArticle({ article: post, site, images, ssh, dataDir: wpRoot });
  assert.equal(second.updated, true);
  const calls = readFileSync(join(wpRoot, 'calls.log'), 'utf8');
  assert.equal(calls.match(/^post create/gm).length, 1, 'запись создана один раз');
  assert.match(calls, /^post update 15 .*content\.html --post_status=publish --post_title=Статья с 'кавычкой' --post_name=wp-statya/m);
  assert.match(calls, /--meta_input=\{"_yoast_wpseo_metadesc":"--porcelain начинается с дефисов"/);
  assert.match(calls, /media import .*cover\.jpg --post_id=15 --featured_image/);
  assert.ok(calls.includes(join(home, '.amp-content', 'tmp')), 'временные файлы — в домашнем каталоге');
});

test('домашний каталог SFTP внутри web_root — бэкап уходит в /tmp/amp-content-backups', async () => {
  const site = mkdtempSync(join(tmpdir(), 'seo-chroot-'));
  writeFileSync(join(site, 'a.txt'), 'старое');
  const chroot = await startSshServer({ home: site });
  try {
    const saved = await withSsh({ host: '127.0.0.1', port: chroot.port, username: 'u', authType: 'key' }, chroot.privateKey,
      (client) => writeWithBackup(client, site, 'a.txt', 'новое'));
    assert.ok(saved.backup.startsWith('/tmp/amp-content-backups/'), saved.backup);
    assert.equal(readFileSync(saved.backup, 'utf8'), 'старое');
    assert.ok(!files(site).some((name) => name.includes('amp-content')));
  } finally { chroot.close(); }
});
