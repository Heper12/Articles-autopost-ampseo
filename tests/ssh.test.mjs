import test from 'node:test';
import assert from 'node:assert/strict';
import { cdRoot, connect, normalizeRoot, resolveInside } from '../app/seo/ssh.mjs';

test('пути внутри корня сайта разрешены', () => {
  assert.equal(resolveInside('/var/www/site/', ''), '/var/www/site');
  assert.equal(resolveInside('/var/www/site', 'blog/index.html'), '/var/www/site/blog/index.html');
  assert.equal(resolveInside('/var/www/site', '/var/www/site/a/../b.txt'), '/var/www/site/b.txt');
  assert.equal(resolveInside('/var/www/site', './x/./y'), '/var/www/site/x/y');
});

test('выход за корень отклоняется', () => {
  for (const path of ['../etc/passwd', '../../root/.ssh/id_rsa', '/etc/passwd', '/var/www/site-other/x', '/var/www/site/../site2', 'a/../../x', 'a\0b']) {
    assert.throws(() => resolveInside('/var/www/site', path), /корня|Недопустимый/, path);
  }
  assert.throws(() => normalizeRoot('relative/path'), /абсолютным/);
});

test('команда выполняется из корня сайта; корень — только безопасные символы', () => {
  assert.equal(cdRoot('/var/www/site-1.ru', 'ls'), `cd '/var/www/site-1.ru' && ls`);
  assert.equal(cdRoot('', 'ls'), 'ls');
  for (const root of ['/var/www/$(id)', "/var/www/it's", '/var/www/`id`', '/var/www/a b', '/var/www/a;rm']) assert.throws(() => normalizeRoot(root), /абсолютным/, root);
});

test('shellQuote: одинарные кавычки, подстановки не выполняются', async () => {
  const { shellQuote } = await import('../app/seo/util.mjs');
  const { execFileSync } = await import('node:child_process');
  const value = `$(echo X) \`echo Y\` 'кавычка' "двойные" \\ $HOME`;
  assert.equal(execFileSync('bash', ['-c', `printf %s ${shellQuote(value)}`]).toString(), value);
});

test('без настроек SSH — понятная ошибка, без сети', async () => {
  await assert.rejects(connect({}, 'x'), /SSH не настроен/);
  await assert.rejects(connect({ host: 'h', username: 'u' }, ''), /SSH не настроен/);
});
