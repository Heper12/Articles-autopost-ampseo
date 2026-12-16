// WP-плагин AMP Content: синтаксис PHP, логика защиты полей / HMAC / checksum на заглушках WordPress, сборка zip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildZip } from '../scripts/build-wp-plugin.mjs';
import { checksum, sign } from '../app/seo/targets.mjs';

const repo = join(import.meta.dirname, '..');
const pluginDir = join(repo, 'integrations', 'wordpress', 'amp-content');
const walk = (dir) => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });
const php = (args, input) => execFileSync('php', args, { input, encoding: 'utf8' });

test('php -l: все файлы плагина и приёмника хука', () => {
  const files = [...walk(pluginDir).filter((file) => file.endsWith('.php')), join(repo, 'integrations', 'hook', 'amp-receiver.php')];
  assert.ok(files.length >= 10);
  for (const file of files) assert.match(php(['-l', file]), /No syntax errors/, file);
});

test('логика плагина на заглушках WP: защита amp_*, публикация без дублей, картинки, checksum, откат слага (в т.ч. блочный редактор), HMAC из Node', () => {
  const token = 'token-0123456789abcdef';
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = 'a'.repeat(32);
  const body = JSON.stringify({ ampId: 'a1', title: 'Т' });
  const results = JSON.parse(php([join(repo, 'tests', 'php', 'wp-plugin-check.php'), 'web', token, String(timestamp), nonce, sign(token, { timestamp, nonce, method: 'POST', route: '/articles', body }), body]));
  assert.deepEqual(Object.entries(results).filter(([, ok]) => !ok).map(([name]) => name), []);
  assert.ok(Object.keys(results).length >= 28);
});

test('плагин активен + WP-CLI (цели wp-posts/wp-cpt-existing): сервис пишет amp_*, возврат в post разрешён', () => {
  const results = JSON.parse(php([join(repo, 'tests', 'php', 'wp-plugin-check.php'), 'cli', 'x', '0', 'n', 's', '{}']));
  assert.deepEqual(results, { 'cli add amp_id': true, 'cli update amp_revision': true, 'cli type change allowed': true });
});

test('checksum PHP (плагин) = checksum Node (сервис)', () => {
  const html = '<p>Текст с  пробелами</p>\r\n\t<h2>Заголовок</h2>  ';
  const code = `define('AMP_CONTENT_TESTING', true); require '${join(pluginDir, 'includes', 'functions.php')}'; echo amp_content_checksum(stream_get_contents(STDIN));`;
  assert.equal(php(['-r', code], html), checksum(html));
});

test('сборка amp-content.zip: папка amp-content/ в корне, все файлы плагина', () => {
  const { output, files } = buildZip();
  const zip = readFileSync(output);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(files, walk(pluginDir).length);
  for (const name of ['amp-content/amp-content.php', 'amp-content/uninstall.php', 'amp-content/RULES.md', 'amp-content/templates/single-amp_article.php']) assert.ok(zip.includes(Buffer.from(name)), name);
  const listing = execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(z.testzip() or "ok")', output], { encoding: 'utf8' });
  assert.equal(listing.trim(), 'ok');
});

test('uninstall.php не удаляет статьи', () => {
  const source = readFileSync(join(pluginDir, 'uninstall.php'), 'utf8');
  assert.ok(!/wp_delete_post|DELETE FROM|delete_post_meta/.test(source));
});
