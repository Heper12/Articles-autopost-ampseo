// Генерация статьи (Z.AI или демо) и изображений (Z.AI или SVG-обложка).
import { aiConfig } from '../ai-settings.mjs';
import { recordUsage, tokensOf } from '../ai-usage.mjs';
import { normalizeImage } from '../zai-images.mjs';
import { keepSiteLinks, plainText, sanitizeHtml } from './sanitize.mjs';
import { capitalize, clip, demoForced, escapeHtml, hostOf, rng, slugify, stems } from './util.mjs';

// Z.AI: обычный API — https://api.z.ai/api/paas/v4, подписка GLM Coding Plan — https://api.z.ai/api/coding/paas/v4.
// Настройки — из «ИИ и ключи» (БД), env — запасной вариант (см. app/ai-settings.mjs).
export const baseUrl = () => aiConfig().baseUrl.replace(/\/+$/, '');
export const textModel = () => aiConfig().textModel;
export const reasoningEffort = () => aiConfig().reasoningEffort;
export const maxTokens = () => aiConfig().maxTokens;
const reasoningModel = (model) => /^glm-5/.test(model);
export const zaiKey = () => (demoForced() ? '' : aiConfig().apiKey || '');
export const generatorName = () => (zaiKey() ? 'zai' : 'demo');

const pathOf = (url) => { const parsed = URL.parse(url); return parsed ? parsed.pathname : url; };

// 2–4 внутренние ссылки на реальные страницы из анализа: посадочная кластера и самые близкие по словам.
export function pickLinks(cluster, pages, count = 3) {
  const topic = new Set(stems([cluster.name, ...(cluster.queries || []).map((item) => item.q)].join(' ')));
  const candidates = pages.filter((page) => !['home', 'category'].includes(page.kind) && !/kontakt|contact|privacy|politik|login|cart|korzin/i.test(page.url));
  const scored = candidates.map((page) => {
    const words = stems(`${page.title} ${page.h1}`);
    const overlap = words.filter((word) => topic.has(word)).length;
    return { page, score: (page.url === cluster.landingUrl ? 10 : 0) + overlap * 2 + (page.kind === 'service' ? 1 : 0) + Math.min(page.inlinks || 0, 10) / 10 };
  }).sort((a, b) => b.score - a.score || a.page.url.localeCompare(b.page.url));
  return scored.slice(0, Math.max(2, Math.min(4, count))).map(({ page }) => ({ anchor: anchorFor(page), url: page.url }));
}

function anchorFor(page) {
  const text = clip(page.h1 || page.title.split(/[|—–-]/)[0], 80);
  return text ? (/^.[a-zа-яё]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text) : pathOf(page.url);
}

function refinementText(refinements, target) {
  return refinements.filter((item) => item.target === 'both' || item.target === target).map((item) => item.note).filter(Boolean);
}

// Ссылки из ответа модели оставляем только на известные страницы; недостающие добавляем блоком «Читайте также».
export function finishArticle(raw, { cluster, pages, site, generator, existingSlugs = [] }) {
  const domain = hostOf(site?.domain || pages[0]?.url || '');
  const known = new Map(pages.map((page) => [pathOf(page.url), page.url]));
  let links = (Array.isArray(raw.links) ? raw.links : []).map((item) => ({ anchor: clip(item?.anchor, 120), url: known.get(pathOf(String(item?.url || ''))) }))
    .filter((item) => item.anchor && item.url);
  links = links.filter((item, index) => links.findIndex((other) => other.url === item.url) === index).slice(0, 4);
  if (links.length < 2) for (const extra of pickLinks(cluster, pages, 4)) if (links.length < 3 && !links.some((item) => item.url === extra.url)) links.push(extra);
  // Внешние ссылки из ответа модели разворачиваются в текст: в статье остаются только ссылки на свой сайт.
  let html = keepSiteLinks(sanitizeHtml(raw.html), domain);
  const missing = links.filter((item) => !html.includes(`href="${escapeHtml(pathOf(item.url))}"`) && !html.includes(`href="${escapeHtml(item.url)}"`));
  if (missing.length) {
    html += `\n<h2>Читайте также</h2>\n<ul>${missing.map((item) => `<li><a href="${escapeHtml(pathOf(item.url))}">${escapeHtml(item.anchor)}</a></li>`).join('')}</ul>`;
  }
  const title = clip(raw.title, 160) || cluster.name;
  let slug = /^[a-z0-9-]{3,80}$/.test(raw.slug || '') ? raw.slug : slugify(title);
  for (let n = 2; existingSlugs.includes(slug); n += 1) slug = `${slug.replace(/-\d+$/, '')}-${n}`;
  const keywords = [...new Set([...(Array.isArray(raw.keywords) ? raw.keywords : []).map((item) => clip(item, 80).toLowerCase()), ...cluster.queries.slice(0, 5).map((item) => item.q)])].filter(Boolean).slice(0, 12);
  return {
    title, slug, generator,
    metaTitle: clip(raw.metaTitle, 70) || clip(title, 70),
    metaDescription: clip(raw.metaDescription, 170) || clip(plainText(raw.lead || html), 160),
    lead: clip(plainText(raw.lead), 600),
    html, keywords, links: links.map((item) => ({ anchor: item.anchor, url: item.url })),
  };
}

export function articlePrompt({ project, site, cluster, pages, existingTitles, refinements, previous }) {
  const links = pickLinks(cluster, pages, 4);
  const brief = {
    сайт: hostOf(site.domain), раздел: site.articlesPath, компания: project.name, город: project.city || undefined,
    аудитория: project.audience || undefined, тон: project.tone || 'Понятно и по делу', факты: clip(project.facts, 2000) || undefined,
    кластер: cluster.name, запросы: cluster.queries.slice(0, 15).map((item) => item.q),
    посадочная: cluster.landingUrl || undefined, текущаяПозиция: cluster.position ?? undefined,
    задача: cluster.status === 'strengthen' ? 'Статья-поддержка: усилить посадочную страницу, сослаться на неё и не повторять её текст.' : 'Новая статья под кластер без посадочной страницы.',
    страницыСайтаДляСсылок: links.map((item) => ({ url: pathOf(item.url), анкорПример: item.anchor })),
    ужеЕстьНаСайте: existingTitles.slice(0, 60),
    постоянныеТребования: clip(site.guidelines, 3000) || undefined,
    уточнения: refinementText(refinements, 'text'),
    прошлаяВерсия: previous ? { title: previous.title, lead: previous.lead } : undefined,
  };
  return [
    { role: 'system', content: 'Ты опытный SEO-редактор русскоязычных сайтов. Пишешь полезные, фактологически аккуратные статьи без воды и без выдуманных цифр, цен и гарантий. ' +
      'Не дублируешь темы, которые уже есть на сайте. Ответ — только JSON.' },
    { role: 'user', content: 'Напиши статью для раздела статей сайта по брифу.\n' + JSON.stringify(brief, null, 1) + '\n\n' +
      'Верни JSON: {"title": "заголовок H1 до 90 символов", "slug": "латиница-через-дефис", "metaTitle": "до 65 символов", "metaDescription": "до 160 символов", ' +
      '"lead": "вводный абзац 2–3 предложения", "html": "тело статьи: только <h2>, <h3>, <p>, <ul>, <ol>, <li>, <strong>, <em>, <a href>, <blockquote>, <table>; без <h1> и без изображений; 6000–9000 знаков", ' +
      '"keywords": ["ключи из кластера"], "links": [{"anchor": "естественный анкор", "url": "/путь-из-списка"}]}. ' +
      'В html вставь 2–4 ссылки только на страницы из списка страницыСайтаДляСсылок, с теми же url, естественными анкорами внутри абзацев. ' +
      'Соблюдай постоянные требования и учти все уточнения. Ключевые запросы используй естественно, без переспама.' },
  ];
}

// Тело запроса: у GLM-5.x рассуждение не отключается (thinking:disabled даёт ошибку) — только reasoning_effort.
export function chatBody(messages, model = textModel()) {
  return {
    model, messages, response_format: { type: 'json_object' }, temperature: 0.7, max_tokens: maxTokens(),
    ...(reasoningModel(model) ? { reasoning_effort: reasoningEffort() } : { thinking: { type: 'disabled' } }),
  };
}

export async function zaiArticle(context, { apiKey = zaiKey(), model = textModel(), http = fetch } = {}) {
  const response = await http(`${baseUrl()}/chat/completions`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(300_000),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(chatBody(articlePrompt(context), model)),
  }).catch((error) => { throw new Error(error?.name === 'TimeoutError' ? 'Z.AI не ответил за 5 минут. Попробуйте перегенерировать.' : 'Z.AI недоступен из сети сервера.'); });
  const body = await response.text();
  // Расход токенов пишем из каждого ответа, даже если текст не подошёл (токены всё равно потрачены).
  if (response.ok) { let usage = null; try { usage = JSON.parse(body).usage; } catch {} recordUsage({ kind: 'text', model, ...tokensOf(usage) }); }
  if (!response.ok) throw new Error(`Z.AI вернул ошибку (HTTP ${response.status}). ${response.status === 429 ? 'Превышен лимит запросов, попробуйте позже.' : ''}`.trim());
  let raw;
  try {
    const choice = JSON.parse(body).choices?.[0];
    if (choice?.finish_reason === 'length') throw new Error('length');
    const content = choice?.message?.content || '';
    raw = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch (error) {
    if (error.message === 'length') throw new Error('Z.AI упёрся в лимит длины ответа. Увеличьте SEO_MAX_TOKENS или уменьшите SEO_REASONING_EFFORT.');
    throw new Error('Z.AI вернул ответ не в формате статьи. Попробуйте перегенерировать.');
  }
  if (typeof raw?.html !== 'string' || plainText(raw.html).length < 400) throw new Error('Z.AI вернул слишком короткий текст. Попробуйте перегенерировать.');
  return raw;
}

// Демо-генератор: структурная статья по кластеру. Уточнения учитываются простыми правилами.
export function demoArticle({ project, site, cluster, pages, refinements = [], revision = 0 }) {
  const topic = cluster.name;
  const lower = topic[0].toLowerCase() + topic.slice(1);
  const brand = project.name || hostOf(site.domain);
  const notes = [site.guidelines || '', ...refinementText(refinements, 'text')].join(' ').toLowerCase();
  const short = /коротк|короч|кратк|сократ|меньше текста/.test(notes);
  const long = /подробн|длинн|расшир|больше текста|примеры|кейс/.test(notes);
  const table = /таблиц|сравнен/.test(notes);
  const year = new Date().getFullYear();
  const titles = [`${topic}: что важно знать в ${year} году`, `${topic} — практическое руководство`, `${topic}: разбор с примерами и чек-листом`];
  const title = titles[revision % titles.length];
  const links = pickLinks(cluster, pages, 3);
  const link = (item) => `<a href="${escapeHtml(pathOf(item.url))}">${escapeHtml(item.anchor)}</a>`;
  const queries = cluster.queries.map((item) => item.q);
  const random = rng(`${cluster.name}:${revision}`);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const parts = [];
  parts.push(`<h2>Что такое ${escapeHtml(lower)} и почему это важно</h2>`,
    `<p>Запросы вроде «${escapeHtml(queries[0])}»${queries[1] ? ` и «${escapeHtml(queries[1])}»` : ''} задают люди, которые уже столкнулись с задачей и ищут понятный ответ. ` +
    `${pick(['Разберёмся, из чего складывается результат и где чаще всего теряются время и деньги.', 'Ниже — что на самом деле влияет на результат и как к нему прийти без лишних затрат.'])}</p>`,
    `<p>Если нужен готовый результат под ключ, загляните на страницу «${link(links[0])}» — там описано, как мы работаем с такими задачами.</p>`);
  parts.push('<h2>От чего зависит результат</h2>', '<ul>' + [
    '<strong>Цель и исходные данные.</strong> Сначала фиксируем, что считаем успехом и с какой точки начинаем.',
    '<strong>Полнота информации.</strong> Человек должен найти ответ на свой вопрос без звонка и поиска по сайту.',
    '<strong>Техническое состояние.</strong> Скорость, корректная индексация и отсутствие дублей.',
    '<strong>Регулярность.</strong> Разовые действия дают короткий эффект, системная работа — устойчивый.',
  ].map((item) => `<li>${item}</li>`).join('') + '</ul>');
  if (table) {
    parts.push('<h2>Сравнение подходов</h2>', '<table><thead><tr><th>Подход</th><th>Плюсы</th><th>Минусы</th></tr></thead><tbody>' +
      '<tr><td>Своими силами</td><td>Дешевле на старте</td><td>Долго, высокий риск ошибок</td></tr>' +
      '<tr><td>С подрядчиком</td><td>Опыт и предсказуемые сроки</td><td>Нужно выбрать надёжного исполнителя</td></tr></tbody></table>');
  }
  parts.push('<h2>Пошаговый план</h2>', '<ol>' + [
    'Оцените текущую ситуацию и соберите данные.', 'Определите приоритеты: что даст эффект быстрее всего.',
    'Составьте план работ с понятными сроками.', 'Внедряйте изменения по одному и фиксируйте результат.', 'Через месяц сравните показатели и скорректируйте план.',
  ].map((item) => `<li>${item}</li>`).join('') + '</ol>');
  if (links[1]) parts.push(`<p>Смежная задача подробно разобрана на странице «${link(links[1])}».</p>`);
  if (long) {
    parts.push('<h2>Пример из практики</h2>', `<p>Типичная ситуация: работы по теме «${escapeHtml(lower)}» велись урывками, и результат быстро откатывался. ` +
      'После аудита составили план на три месяца, закрыли технические ошибки и дописали недостающие материалы — показатели стали расти стабильно.</p>');
  }
  if (!short) {
    parts.push('<h2>Частые ошибки</h2>', '<ul>' + ['Делать всё сразу и не понимать, что сработало.', 'Копировать решения конкурентов без учёта своей специфики.',
      'Не измерять результат.', 'Бросать работу после первых изменений.'].map((item) => `<li>${item}</li>`).join('') + '</ul>');
  }
  if (!short && queries.length > 1) {
    parts.push('<h2>Вопросы и ответы</h2>');
    for (const q of queries.slice(1, 4)) parts.push(`<h3>${escapeHtml(capitalize(q))}${/^(как|что|сколько|почему|зачем|где|когда|какой|какая|какие|какое|можно|нужно|чем|кто|ли)\s/i.test(q) ? '?' : ''}</h3>`, '<p>Короткий ответ зависит от исходной ситуации. Опишите задачу — подскажем, с чего начать именно в вашем случае.</p>');
  }
  if (project.facts?.trim()) parts.push('<h2>Коротко о нас</h2>', `<p>${escapeHtml(clip(project.facts, 400))}</p>`);
  parts.push('<h2>Итог</h2>', `<p>${escapeHtml(capitalize(lower))} — задача, которая решается системно. ${links[2] ? `Начните с малого, а если нужна помощь — посмотрите «${link(links[2])}».` : `Если нужна помощь — обращайтесь в ${escapeHtml(brand)}.`}</p>`);
  return {
    title, slug: slugify(topic), metaTitle: clip(`${topic} — ${brand}`, 65),
    metaDescription: clip(`${topic}: от чего зависит результат, пошаговый план и частые ошибки. Практические советы — ${brand}.`, 160),
    lead: `Разбираем тему «${lower}» простым языком: что на что влияет, какие шаги дают эффект и каких ошибок избежать.`,
    html: parts.join('\n'), keywords: queries.slice(0, 8), links,
  };
}

export async function writeArticle(context, options = {}) {
  const key = options.apiKey ?? zaiKey();
  const raw = key ? await zaiArticle(context, { ...options, apiKey: key }) : demoArticle(context);
  return finishArticle(raw, { ...context, generator: key ? 'zai' : 'demo' });
}

// ——— Изображения ———

const wrap = (text, width, lines) => {
  const result = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if ((line + ' ' + word).trim().length > width && line) { result.push(line); line = word; }
    else line = (line + ' ' + word).trim();
  }
  if (line) result.push(line);
  if (result.length > lines) { result.length = lines; result[lines - 1] = result[lines - 1].replace(/\s*\S*$/, '') + '…'; }
  return result;
};

export function placeholderSvg({ title, domain, role = 'cover', seed = '', palette }) {
  const colors = effectivePalette(palette);
  const [c1, c2 = c1, c3 = c2] = colors.colors;
  const [width, height] = role === 'hero' ? [1600, 640] : [1200, 630];
  const random = rng(`${title}:${role}:${seed}`);
  const circles = Array.from({ length: 5 }, (_, i) => {
    const r = Math.round(80 + random() * 220);
    return `<circle cx="${Math.round(random() * width)}" cy="${Math.round(random() * height)}" r="${r}" fill="${[c3, colors.accent, '#ffffff'][i % 3]}" opacity="${(0.06 + random() * 0.12).toFixed(2)}"/>`;
  }).join('');
  const lines = wrap(title, role === 'hero' ? 34 : 26, 3);
  const size = role === 'hero' ? 64 : 58;
  const top = height / 2 - ((lines.length - 1) * size * 1.18) / 2 + (role === 'hero' ? 10 : 20);
  const text = lines.map((line, i) => `<text x="${role === 'hero' ? 110 : 80}" y="${Math.round(top + i * size * 1.18)}" font-size="${size}" font-weight="700" fill="#fff">${escapeHtml(line)}</text>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, 'Segoe UI', Roboto, Arial, sans-serif">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="0.55" stop-color="${c2}"/><stop offset="1" stop-color="${c3}"/></linearGradient></defs>
<rect width="${width}" height="${height}" fill="url(#g)"/>${circles}
<rect x="${role === 'hero' ? 110 : 80}" y="${role === 'hero' ? 70 : 64}" width="150" height="40" rx="20" fill="#ffffff" opacity="0.16"/>
<text x="${(role === 'hero' ? 110 : 80) + 75}" y="${role === 'hero' ? 97 : 91}" font-size="20" fill="#fff" text-anchor="middle" font-weight="600">Статья</text>
${text}
<text x="${role === 'hero' ? 110 : 80}" y="${height - 60}" font-size="24" fill="#fff" opacity="0.75">${escapeHtml(hostOf(domain))}</text>
</svg>`;
}

// ——— Палитра и структура промпта картинок ———
export const defaultPalette = Object.freeze({ colors: ['#241a35', '#5c38b0', '#465bda'], accent: '#8b6cf0' });
export const defaultExclude = Object.freeze(['любой текст, буквы и цифры', 'иероглифы', 'вывески и экраны с надписями', 'логотипы', 'водяные знаки', 'лица крупным планом']);
const hex = /^#[0-9a-f]{6}$/i;

// Палитра: до 5 цветов #rrggbb + акцент. null/'' — сбросить (взять палитру проекта / по умолчанию).
export function paletteInput(value, fail) {
  if (value === null || value === '') return null;
  if (!value || typeof value !== 'object' || !Array.isArray(value.colors)) fail(400, 'Палитра: список цветов и акцент.');
  const colors = [...new Set(value.colors.map((item) => String(item).trim().toLowerCase()).filter(Boolean))];
  if (!colors.length || colors.length > 5 || colors.some((item) => !hex.test(item))) fail(400, 'Палитра — от 1 до 5 цветов в формате #rrggbb.');
  const accent = value.accent ? String(value.accent).trim().toLowerCase() : '';
  if (accent && !hex.test(accent)) fail(400, 'Акцентный цвет — в формате #rrggbb.');
  return { colors, accent: accent || colors.at(-1) };
}
export const effectivePalette = (...candidates) => candidates.find((item) => item?.colors?.length) || defaultPalette;

// Пожелания к картинкам копятся между генерациями: «Добавить», «Убрать» (удалённое не возвращается, пока его явно не добавят), «Изменить».
const listInput = (value) => (Array.isArray(value) ? value : String(value ?? '').split(/\n|;/)).map((item) => clip(item, 200)).filter(Boolean).slice(0, 10);
const without = (list, items) => list.filter((item) => !items.some((other) => other.toLowerCase() === item.toLowerCase()));
const union = (list, items) => [...list, ...without(items, list)].slice(-15);
export function mergeImageSpec(spec = {}, edits = {}) {
  const add = listInput(edits.add);
  const remove = listInput(edits.remove);
  const change = listInput(edits.change);
  return {
    ...spec,
    add: union(without(spec.add || [], remove), add),
    remove: union(without(spec.remove || [], add), remove),
    change: union(spec.change || [], change),
  };
}

const keywordText = (keywords = []) => keywords.map((item) => (typeof item === 'string' ? item : item?.q)).filter(Boolean).slice(0, 4).join(', ');

// Промпт (по-русски — его видит и правит пользователь): конкретная сцена по теме + стиль + палитра + что должно быть + чего НЕ должно быть + формат.
// Заголовок не берём в кавычки: модель картинок пытается его «написать» — отсюда битые надписи и иероглифы.
export function imagePrompt(role, article, refinements = [], { palette, spec = {} } = {}) {
  const colors = effectivePalette(palette);
  const notes = refinementText(refinements, 'images');
  const topic = String(article.title || '').replace(/[«»"“”]/g, '');
  const lead = clip(article.lead, 220).replace(/[«»"“”]/g, '').replace(/[.!?…\s]+$/, '');
  const topics = keywordText(article.keywords);
  const must = [...(spec.add || []), ...notes];
  return [
    `Сюжет: ${role === 'hero' ? 'широкая сцена для первого экрана статьи' : 'обложка карточки статьи'} — реальные предметы, люди за работой или место, по которым тема понятна без слов. Тема: ${topic}${lead ? `. Суть: ${lead}` : ''}${topics ? `. Ключевые понятия: ${topics}` : ''}.`,
    'Стиль: реалистичная коммерческая фотография или детальная фотореалистичная 3D-сцена, профессиональный свет, резкий фокус, высокая детализация, естественные пропорции, чистый фон без мусора.',
    `Палитра: ${colors.colors.join(', ')}; акцентный цвет ${colors.accent}.`,
    `Что должно быть: ${must.length ? must.join('; ') : 'главный предмет темы крупно, 1–3 смысловых объекта, понятная композиция'}.`,
    ...(spec.change?.length ? [`Изменить: ${spec.change.join('; ')}.`] : []),
    `Чего НЕ должно быть: ${[...defaultExclude, ...without(spec.remove || [], defaultExclude)].join(', ')}.`,
    `Формат: ${role === 'hero' ? 'горизонтальный 16:9, главное — в центре кадра, по краям спокойный фон' : 'горизонтальный 3:2, главный объект занимает треть-половину кадра'}, без рамок, коллажей и подписей.`,
  ].join('\n');
}

// Обязательное окончание промпта для модели картинок (по-английски — так модель слушается лучше).
export const noTextRule = 'Absolutely no text anywhere in the image: no letters, words, numbers, captions, labels, signs, logos, watermarks, Chinese or any other characters, no screens or papers with writing. Photorealistic, sharp focus, high detail, clean composition, natural proportions, no distorted hands or faces, no artifacts.';

// Русский промпт → английский промпт для glm-image через текстовую модель: конкретная сцена, все пожелания, без текста на картинке.
export async function visualPrompt(promptRu, role, { apiKey = zaiKey(), model = textModel(), http = fetch } = {}) {
  const messages = [
    { role: 'system', content: 'You write prompts for the text-to-image model glm-image. Turn the Russian brief into ONE English prompt of 60-120 words that describes a concrete, realistic, meaningful scene: real objects, setting, people in action if relevant, composition, camera angle, lighting, colors from the palette. The scene must make the topic obvious without any words. Keep every "must have", "must not have" and "change" wish from the brief. Never ask for text, letters, labels, signs, documents, screens with writing, charts with numbers, logos or brand names. Return JSON {"prompt": "..."}.' },
    { role: 'user', content: `Image role: ${role === 'hero' ? 'wide hero banner 16:9' : 'article cover 3:2'}.\nBrief:\n${promptRu}` },
  ];
  const response = await http(`${baseUrl()}/chat/completions`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, response_format: { type: 'json_object' }, temperature: 0.6, max_tokens: 4000,
      ...(reasoningModel(model) ? { reasoning_effort: 'low' } : { thinking: { type: 'disabled' } }) }),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  let usage = null;
  let prompt = '';
  try { const json = JSON.parse(body); usage = json.usage; prompt = JSON.parse(String(json.choices?.[0]?.message?.content || '').replace(/^```(?:json)?\s*|\s*```$/g, '')).prompt || ''; } catch {}
  recordUsage({ kind: 'text', model, ...tokensOf(usage) });
  prompt = String(prompt).replace(/\s+/g, ' ').trim();
  if (prompt.length < 40 || /[а-яё]/i.test(prompt)) throw new Error('bad prompt');
  return prompt.slice(0, 1500);
}

// Картинки выключены в «ИИ и ключи» (или SEO_IMAGE_PROVIDER=none) — всегда SVG-обложки.
export const imageKey = () => (aiConfig().images.enabled ? zaiKey() : '');
// glm-image: рекомендованные размеры из docs.z.ai — обложка 1568x1056 (≈3:2), главный экран 1728x960 (16:9).
export const imageSizes = { cover: '1568x1056', hero: '1728x960' };
const imageEndpoint = 'https://api.z.ai/api/paas/v4/images/generations';

async function limited(response, limit) {
  const parts = [];
  let length = 0;
  for await (const part of response.body || []) {
    length += part.length;
    if (length > limit) throw new Error('Файл изображения слишком большой.');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

export async function zaiImage(apiKey, prompt, size, { http = fetch, normalize = normalizeImage } = {}) {
  const response = await http(imageEndpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: aiConfig().images.model || 'glm-image', prompt, size }),
  });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Z.AI вернул ошибку генерации изображения (HTTP ${response.status}).`); }
  const address = URL.parse(JSON.parse((await limited(response, 64 * 1024)).toString('utf8')).data?.[0]?.url);
  if (address?.protocol !== 'https:' || address.username || address.password) throw new Error('Z.AI не вернул ссылку на изображение.');
  recordUsage({ kind: 'image', model: aiConfig().images.model || 'glm-image', images: 1 });
  // Ключ уходит только на фиксированный адрес генерации; ссылка на файл скачивается без него.
  const download = await http(address.href, { redirect: 'error', signal: AbortSignal.timeout(40_000) });
  if (!download.ok) { await download.body?.cancel(); throw new Error('Не удалось скачать изображение Z.AI.'); }
  return normalize(await limited(download, 12 * 1024 * 1024), undefined, 1920);
}

// quota.available() — есть ли место в месячном лимите; quota.debit() — списать, вызывается только после успешной генерации.
// palette/spec — палитра и накопленные пожелания; prompts — промпт, отредактированный вручную (для обложки/hero), главнее собранного.
// translate — русский промпт → английский (по умолчанию для настоящей генерации Z.AI); сбой перевода — уходит русский промпт с тем же запретом текста.
export async function makeImages({ article, site, refinements = [], revision = 0, apiKey = imageKey(), generate = zaiImage, quota = { available: () => true, debit: () => {} }, roles = ['cover', 'hero'], palette, spec = {}, prompts = {}, translate = generate === zaiImage ? visualPrompt : null }) {
  const images = [];
  for (const role of roles) {
    const brief = String(prompts[role] || '').trim() || imagePrompt(role, article, refinements, { palette, spec });
    let prompt = brief;
    let image = null;
    let note = '';
    if (apiKey) {
      if (!quota.available()) note = 'Месячный лимит картинок исчерпан — поставлена обложка-заглушка.';
      else {
        try {
          let visual = brief;
          if (translate && /[а-яё]/i.test(brief)) visual = await translate(brief, role, { apiKey }).catch(() => brief);
          prompt = `${visual}\n${noTextRule}`;
          const result = await generate(apiKey, prompt, imageSizes[role]);
          image = { role, type: result.type, bytes: result.bytes, prompt, generator: 'zai' };
          quota.debit();
        } catch { note = 'Z.AI не сгенерировал картинку — поставлена обложка-заглушка.'; }
      }
    }
    images.push(image || { role, type: 'image/svg+xml', bytes: Buffer.from(placeholderSvg({ title: article.title, domain: site.domain, role, seed: revision, palette })), prompt, generator: 'placeholder', note });
  }
  return images;
}
