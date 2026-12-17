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

test('вложенность: незакрытый <ol> не утягивает хвост статьи в список, новый li закрывает предыдущий, p в p, li вне списка', async () => {
  const { sanitizeHtml } = await import('../app/seo/sanitize.mjs');
  const items = ['Аудит сайта', 'Сбор семантического ядра', 'Технические доработки', 'Работа со структурой', 'Контент', 'Внешние ссылки', 'Аналитика и отчётность']
    .map((t) => `<li><strong>${t}.</strong> Описание.</li>`).join('\n');
  const html = sanitizeHtml(`<p>Этапы:</p>\n<ol>\n${items}\n<p>Когда нужно агентство:</p>\n<ul><li>есть бюджет;</li></ul>\n<h2>Итог</h2><p>Текст.</p>`);
  assert.match(html, /<li><strong>Аналитика и отчётность\.<\/strong> Описание\.<\/li>\n<\/ol><p>Когда нужно агентство:<\/p>/);
  assert.match(html, /<\/ul>\n<h2>Итог<\/h2><p>Текст\.<\/p>$/);
  assert.equal((html.match(/<ol>/g) || []).length, (html.match(/<\/ol>/g) || []).length);
  assert.doesNotMatch(html, /<ol>(?:(?!<\/ol>)[\s\S])*<(?:p|h2)>/, 'внутри ol нет p/h2');
  assert.equal(sanitizeHtml('<ul><li>один<li>два</ul>'), '<ul><li>один</li><li>два</li></ul>');
  assert.equal(sanitizeHtml('<p>первый<p>второй'), '<p>первый</p><p>второй</p>');
  assert.equal(sanitizeHtml('<p><strong>жирный<h2>Заголовок</h2>'), '<p><strong>жирный</strong></p><h2>Заголовок</h2>');
  assert.equal(sanitizeHtml('<ul><li>пункт<h2>Раздел</h2><p>т</p>'), '<ul><li>пункт</li></ul><h2>Раздел</h2><p>т</p>');
  assert.equal(sanitizeHtml('<li>сирота</li><p>т</p>'), '<ul><li>сирота</li></ul><p>т</p>');
  assert.equal(sanitizeHtml('<ul><li>а<ul><li>б</li></ul></li><li>в</li></ul>'), '<ul><li>а<ul><li>б</li></ul></li><li>в</li></ul>', 'вложенный список в li сохраняется');
  assert.equal(sanitizeHtml('<ul><li>а</li><ul><li>б</li></ul></ul>'), '<ul><li>а</li></ul><ul><li>б</li></ul>');
  assert.equal(sanitizeHtml('<ol><li>а</li>текст<p>п</p>'), '<ol><li>а</li>текст</ol><p>п</p>');
});

test('санитайзер идемпотентен на реальной статье с незакрытым списком', async () => {
  const { sanitizeHtml } = await import('../app/seo/sanitize.mjs');
  const html = '<p>а</p><ol><li>1</li><li>2</li><p>хвост</p><h2>Заголовок</h2><ul><li>x</li></ul></ol>';
  const once = sanitizeHtml(html);
  assert.equal(sanitizeHtml(once), once);
  assert.ok(!/<ol>(?:(?!<\/ol>).)*<h2>/s.test(once));
});
