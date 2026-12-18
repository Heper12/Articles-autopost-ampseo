import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../app/seo/analysis.mjs';
import { demoCrawl, demoGsc, demoTopvisor, demoWebmaster, demoWordstat } from '../app/seo/sources/demo.mjs';
import { finishArticle, imagePrompt, makeImages, noTextRule, visualPrompt, mergeImageSpec, paletteInput, pickLinks, placeholderSvg, writeArticle, zaiArticle } from '../app/seo/writer.mjs';

const result = analyze({ crawl: demoCrawl('ampseo.ru'), gsc: demoGsc('ampseo.ru'), webmaster: demoWebmaster('ampseo.ru'), topvisor: demoTopvisor('ampseo.ru'), wordstat: demoWordstat('ampseo.ru') });
const pages = result.pages;
const cluster = result.clusters.find((item) => item.status === 'need_article');
const project = { name: 'Амплитуда', tone: 'Понятно и по делу', facts: '', audience: '', city: '' };
const site = { domain: 'ampseo.ru', articlesPath: '/blog/' };
const context = { project, site, cluster, pages, existingTitles: [], refinements: [], revision: 0 };

test('демо-генерация: структура, мета, латинский slug, 2–4 реальные внутренние ссылки', async () => {
  const article = await writeArticle(context, { apiKey: '' });
  assert.equal(article.generator, 'demo');
  assert.match(article.slug, /^[a-z0-9-]+$/);
  assert.ok(article.metaTitle.length <= 70 && article.metaDescription.length <= 170);
  assert.ok((article.html.match(/<h2>/g) || []).length >= 4);
  assert.ok(article.links.length >= 2 && article.links.length <= 4);
  const known = new Set(pages.map((page) => page.url));
  for (const link of article.links) {
    assert.ok(known.has(link.url), link.url);
    assert.ok(article.html.includes(`href="${new URL(link.url).pathname}"`));
  }
  assert.ok(article.keywords.includes(cluster.queries[0].q));
});

test('демо учитывает уточнения: короче / таблица', async () => {
  const short = await writeArticle({ ...context, refinements: [{ target: 'text', note: 'Сделай короче' }] }, { apiKey: '' });
  const table = await writeArticle({ ...context, refinements: [{ target: 'both', note: 'добавь таблицу' }] }, { apiKey: '' });
  const images = await writeArticle({ ...context, refinements: [{ target: 'images', note: 'добавь таблицу' }] }, { apiKey: '' });
  assert.doesNotMatch(short.html, /Частые ошибки/);
  assert.match(table.html, /<table>/);
  assert.doesNotMatch(images.html, /<table>/);
});

test('Z.AI: промпт и разбор ответа, чужие ссылки отбрасываются, html санитизируется', async () => {
  let sent;
  const http = async (url, options) => {
    sent = { url, body: JSON.parse(options.body), auth: options.headers.Authorization };
    const content = JSON.stringify({ title: 'Тест', slug: 'test-statya', metaTitle: 'М', metaDescription: 'Д', lead: 'Лид',
      html: '<h2>Раздел</h2><p>' + 'Текст статьи. '.repeat(60) + '<a href="https://evil.com/">плохая</a><script>x</script></p>',
      keywords: ['ключ'], links: [{ anchor: 'аудит', url: '/uslugi/seo-audit/' }, { anchor: 'чужая', url: 'https://evil.com/' }] });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  };
  const raw = await zaiArticle({ ...context, refinements: [{ target: 'text', note: 'без канцелярита' }] }, { apiKey: 'k', model: 'glm-4.5-flash', http });
  assert.equal(sent.url, 'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(sent.body.model, 'glm-4.5-flash');
  assert.deepEqual(sent.body.thinking, { type: 'disabled' });
  assert.equal(sent.auth, 'Bearer k');
  assert.equal(sent.body.response_format.type, 'json_object');
  assert.match(sent.body.messages[1].content, /без канцелярита/);
  assert.match(sent.body.messages[1].content, new RegExp(cluster.queries[0].q));
  const article = finishArticle(raw, { cluster, pages, site, generator: 'zai' });
  assert.equal(article.slug, 'test-statya');
  assert.doesNotMatch(article.html, /script/);
  assert.doesNotMatch(article.html, /evil\.com/, 'внешняя ссылка из html удалена');
  assert.match(article.html, /плохая/, 'текст ссылки сохранён');
  assert.ok(article.links.every((link) => link.url.startsWith('https://ampseo.ru/')));
  assert.ok(article.links.length >= 2);
  assert.match(article.html, /Читайте также/);
});

test('Z.AI: понятная ошибка при HTTP 429', async () => {
  const http = async () => new Response('{}', { status: 429 });
  await assert.rejects(zaiArticle(context, { apiKey: 'k', http }), /лимит/);
});

test('ссылки подбираются по смыслу и посадочной', () => {
  const strengthen = result.clusters.find((item) => item.status === 'strengthen');
  assert.equal(pickLinks(strengthen, pages)[0].url, strengthen.landingUrl);
});

test('изображения: без ключа — SVG-обложка в фирменных цветах; ошибка Z.AI — тоже обложка', async () => {
  const svg = placeholderSvg({ title: 'Заголовок <статьи> & «кавычки»', domain: 'ampseo.ru' });
  assert.match(svg, /#241a35/); assert.match(svg, /#5c38b0/); assert.match(svg, /#465bda/);
  assert.match(svg, /&lt;статьи&gt; &amp;/);
  assert.doesNotMatch(svg, /<script/);
  const placeholder = await makeImages({ article: { title: 'Т' }, site, apiKey: '' });
  assert.deepEqual(placeholder.map((item) => [item.role, item.generator, item.type]), [['cover', 'placeholder', 'image/svg+xml'], ['hero', 'placeholder', 'image/svg+xml']]);
  const failing = await makeImages({ article: { title: 'Т' }, site, apiKey: 'k', generate: async () => { throw new Error('нет сети'); } });
  assert.ok(failing.every((item) => item.generator === 'placeholder'));
  const real = await makeImages({ article: { title: 'Т' }, site, apiKey: 'k', refinements: [{ target: 'images', note: 'светлее' }],
    generate: async (key, prompt) => ({ type: 'image/jpeg', bytes: Buffer.from(prompt) }) });
  assert.ok(real.every((item) => item.generator === 'zai' && /светлее/.test(item.prompt)));
});

test('GLM-5.3 по умолчанию: reasoning_effort вместо thinking, max_tokens, ZAI_BASE_URL для Coding Plan', async () => {
  const saved = { ...process.env };
  try {
    delete process.env.SEO_TEXT_MODEL; delete process.env.SEO_REASONING_EFFORT; delete process.env.SEO_MAX_TOKENS;
    process.env.ZAI_BASE_URL = 'https://api.z.ai/api/coding/paas/v4/';
    let sent;
    const http = async (url, options) => {
      sent = { url, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ title: 'Т', html: '<p>' + 'Текст. '.repeat(100) + '</p>' }) } }] }));
    };
    await zaiArticle(context, { apiKey: 'k', http });
    assert.equal(sent.url, 'https://api.z.ai/api/coding/paas/v4/chat/completions');
    assert.equal(sent.body.model, 'glm-5.3');
    assert.equal(sent.body.reasoning_effort, 'low');
    assert.equal(sent.body.thinking, undefined, 'у GLM-5.3 рассуждение не отключается');
    assert.equal(sent.body.max_tokens, 16384);
    process.env.SEO_REASONING_EFFORT = 'high'; process.env.SEO_MAX_TOKENS = '32000';
    await zaiArticle(context, { apiKey: 'k', http });
    assert.equal(sent.body.reasoning_effort, 'high');
    assert.equal(sent.body.max_tokens, 32000);
    const cut = async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"title":' } }] }));
    await assert.rejects(zaiArticle(context, { apiKey: 'k', http: cut }), /SEO_MAX_TOKENS/);
  } finally { process.env = saved; }
});

test('картинки: размеры glm-image (обложка 1568x1056, hero 1728x960) и месячный лимит', async () => {
  const sizes = [];
  const generate = async (key, prompt, size) => { sizes.push(size); return { type: 'image/jpeg', bytes: Buffer.from('x') }; };
  let used = 0;
  const quota = { available: () => used < 1, debit: () => { used += 1; } };
  const images = await makeImages({ article: { title: 'Т' }, site, apiKey: 'k', generate, quota });
  assert.deepEqual(sizes, ['1568x1056']);
  assert.deepEqual(images.map((item) => item.generator), ['zai', 'placeholder']);
  assert.match(images[1].note, /лимит/);
  // Ошибка Z.AI лимит не тратит
  used = 0;
  const failed = await makeImages({ article: { title: 'Т' }, site, apiKey: 'k', quota, generate: async () => { throw new Error('500'); } });
  assert.equal(used, 0);
  assert.ok(failed.every((item) => item.generator === 'placeholder'));
  const { zaiImage } = await import('../app/seo/writer.mjs');
  const calls = [];
  const http = async (url, options) => {
    calls.push([url, options.body && JSON.parse(options.body), options.headers?.Authorization]);
    return url.includes('generations') ? Response.json({ data: [{ url: 'https://files.example/x.png' }] }) : new Response('PNG');
  };
  await zaiImage('k', 'p', '1728x960', { http, normalize: async (bytes) => ({ type: 'image/jpeg', bytes }) });
  assert.deepEqual(calls[0], ['https://api.z.ai/api/paas/v4/images/generations', { model: 'glm-image', prompt: 'p', size: '1728x960' }, 'Bearer k']);
  assert.equal(calls[1][2], undefined, 'ключ не уходит на адрес файла');
});

test('промпт картинки: сюжет, стиль, палитра, что должно/не должно быть, формат; пожелания копятся, удалённое не возвращается', () => {
  const fail = (status, message) => { throw new Error(message); };
  const palette = paletteInput({ colors: ['#112233', '#AABBCC'], accent: '#ff0000' }, fail);
  assert.deepEqual(palette, { colors: ['#112233', '#aabbcc'], accent: '#ff0000' });
  assert.throws(() => paletteInput({ colors: ['red'] }, fail), /#rrggbb/);
  assert.throws(() => paletteInput({ colors: ['#000000', '#000001', '#000002', '#000003', '#000004', '#000005'] }, fail), /до 5/);
  let spec = mergeImageSpec({}, { add: 'септик в разрезе\nзелёная лужайка', remove: 'люди' });
  spec = mergeImageSpec(spec, { remove: ['зелёная лужайка'], change: 'ракурс сверху' });
  spec = mergeImageSpec(spec, { add: 'дом на фоне' });
  assert.deepEqual(spec, { add: ['септик в разрезе', 'дом на фоне'], remove: ['люди', 'зелёная лужайка'], change: ['ракурс сверху'] });
  const prompt = imagePrompt('hero', { title: 'Как выбрать септик', lead: 'Разбираем типы.', keywords: ['септик', 'станция'] }, [], { palette, spec });
  const lines = prompt.split('\n');
  assert.match(lines[0], /^Сюжет: широкая сцена для первого экрана статьи — реальные предметы.*Тема: Как выбрать септик\. Суть: Разбираем типы\. Ключевые понятия: септик, станция\.$/);
  assert.doesNotMatch(lines[0], /[«»]/, 'заголовок без кавычек — модель не пытается его написать');
  assert.match(lines[1], /^Стиль: /);
  assert.equal(lines[2], 'Палитра: #112233, #aabbcc; акцентный цвет #ff0000.');
  assert.equal(lines[3], 'Что должно быть: септик в разрезе; дом на фоне.');
  assert.equal(lines[4], 'Изменить: ракурс сверху.');
  assert.equal(lines[5], 'Чего НЕ должно быть: любой текст, буквы и цифры, иероглифы, вывески и экраны с надписями, логотипы, водяные знаки, лица крупным планом, люди, зелёная лужайка.');
  assert.match(lines[6], /^Формат: горизонтальный 16:9/);
  const svg = placeholderSvg({ title: 'T', domain: 'a.ru', palette });
  assert.ok(svg.includes('stop-color="#112233"') && svg.includes('stop-color="#aabbcc"') && !svg.includes('#241a35'));
});

test('makeImages: ручной промпт главнее собранного, палитра уходит в промпт и заглушку', async () => {
  const sent = [];
  const generate = async (key, prompt) => { sent.push(prompt); return { type: 'image/jpeg', bytes: Buffer.from([1]) }; };
  const palette = { colors: ['#010203'], accent: '#040506' };
  const images = await makeImages({ article: { title: 'T' }, site: { domain: 'a.ru' }, apiKey: 'k', generate, palette, prompts: { cover: 'Свой промпт обложки' } });
  assert.equal(sent[0], `Свой промпт обложки\n${noTextRule}`, 'ручной промпт + обязательный запрет текста');
  assert.match(sent[1], /Палитра: #010203; акцентный цвет #040506/);
  assert.deepEqual(images.map((image) => image.prompt), sent);
  const svg = await makeImages({ article: { title: 'T' }, site: { domain: 'a.ru' }, apiKey: '', palette, roles: ['cover'] });
  assert.ok(svg[0].bytes.toString().includes('#010203'));
});

test('картинки: русский промпт переводится в английскую сцену, запрет текста всегда в конце; сбой перевода — русский промпт', async () => {
  const sent = [];
  const generate = async (key, prompt) => { sent.push(prompt); return { type: 'image/jpeg', bytes: Buffer.from('x') }; };
  const translate = async (brief, role) => `A realistic ${role} scene of a septic tank installation`;
  const images = await makeImages({ article: { title: 'Септик' }, site: { domain: 'a.ru' }, apiKey: 'k', generate, translate, roles: ['hero'] });
  assert.equal(images.length, 1, 'только запрошенная роль');
  assert.equal(sent[0], `A realistic hero scene of a septic tank installation\n${noTextRule}`);
  assert.match(noTextRule, /no letters.*Chinese/);
  await makeImages({ article: { title: 'Септик' }, site: { domain: 'a.ru' }, apiKey: 'k', generate, translate: async () => { throw new Error('x'); }, roles: ['cover'] });
  assert.match(sent[1], /^Сюжет: обложка карточки статьи[\s\S]*Absolutely no text/);
  // visualPrompt: ответ GLM с кириллицей отклоняется (модель картинок рисует её буквами).
  const http = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ prompt: 'Сцена с септиком на участке, вид сверху, мягкий свет, много деталей' }) } }] }), { status: 200 });
  await assert.rejects(visualPrompt('бриф', 'cover', { apiKey: 'k', model: 'glm-4.6', http }));
  const ok = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ prompt: 'Top view of a green suburban lawn with an open septic tank hatch, soft daylight, sharp detail' }) } }] }), { status: 200 });
  assert.match(await visualPrompt('бриф', 'cover', { apiKey: 'k', model: 'glm-4.6', http: ok }), /^Top view/);
});
