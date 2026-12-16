import test from 'node:test';
import assert from 'node:assert/strict';
import { safeHref, sanitizeHtml } from '../app/seo/sanitize.mjs';

test('оставляет разрешённую разметку', () => {
  const html = '<h2>Заголовок</h2><p>Текст <strong>жирный</strong> и <em>курсив</em> <a href="/uslugi/">ссылка</a></p><ul><li>раз</li></ul><table><thead><tr><th>А</th></tr></thead><tbody><tr><td colspan="2">Б</td></tr></tbody></table>';
  assert.equal(sanitizeHtml(html), html);
});

test('выбрасывает скрипты, обработчики, стили и опасные ссылки', () => {
  const dirty = '<p onclick="x()" style="color:red">Привет<script>alert(1)</script></p><img src=x onerror=alert(1)>' +
    '<a href="javascript:alert(1)">a</a><a href="jav&#x61;script:alert(1)">b</a><a href="//evil.com">c</a><a href="data:text/html,1">d</a>' +
    '<iframe src="https://evil.com"></iframe><style>p{}</style><div>текст из div</div><!-- комментарий --><svg><script>1</script></svg>';
  const clean = sanitizeHtml(dirty);
  assert.doesNotMatch(clean, /script|onclick|onerror|style|iframe|javascript|evil|data:|<img|<div|комментарий|svg/i);
  assert.match(clean, /<p>Привет<\/p>/);
  assert.match(clean, /текст из div/);
  assert.match(clean, /<a>a<\/a>/);
});

test('img только для своих изображений, ссылки только http(s) и относительные', () => {
  assert.equal(sanitizeHtml('<img src="https://evil.com/x.png" alt="x">'), '');
  assert.equal(sanitizeHtml('<img src="cover.svg" alt="Обложка">'), '<img src="cover.svg" alt="Обложка">');
  assert.equal(safeHref('https://example.ru/a'), 'https://example.ru/a');
  assert.equal(safeHref('/blog/'), '/blog/');
  assert.equal(safeHref('mailto:a@b.ru'), null);
  assert.equal(safeHref(' java\tscript:alert(1)'), null);
});

test('закрывает незакрытые теги, экранирует текст и атрибуты, h1 → h2', () => {
  assert.equal(sanitizeHtml('<p>a < b & c <strong>x'), '<p>a &lt; b &amp; c <strong>x</strong></p>');
  assert.equal(sanitizeHtml('<h1>Т</h1><b>Ж</b>'), '<h2>Т</h2><strong>Ж</strong>');
  assert.equal(sanitizeHtml('<a href="/a?x=1&quot;onmouseover=1">т</a>'), '<a href="/a?x=1&quot;onmouseover=1">т</a>');
  assert.equal(sanitizeHtml('</p></ul>текст'), 'текст');
});

test('незакрытый iframe/script не съедает остальной текст; /\\host и \\\\host отвергаются', async () => {
  assert.equal(sanitizeHtml('<p>начало</p><iframe src="x"><p>остаток</p>'), '<p>начало</p><p>остаток</p>');
  assert.equal(sanitizeHtml('<p>a<script>x</script>b</p><script>хвост'), '<p>ab</p>хвост');
  for (const href of ['/\\evil.com', '\\\\evil.com', '\\/evil.com', '/\\/evil.com']) assert.equal(safeHref(href), null, href);
});

test('в статье остаются только ссылки на свой сайт, чужие разворачиваются в текст', async () => {
  const { keepSiteLinks } = await import('../app/seo/sanitize.mjs');
  const html = sanitizeHtml('<p><a href="https://evil.com/x">злая</a> <a href="/uslugi/">своя</a> <a href="https://www.ampseo.ru/y">абс</a> <a href="http://ampseo.ru.evil.com/">похожая</a> <a href="mailto:a@b">почта</a></p>');
  assert.equal(keepSiteLinks(html, 'ampseo.ru'), '<p>злая <a href="/uslugi/">своя</a> <a href="https://www.ampseo.ru/y">абс</a> похожая почта</p>');
});
