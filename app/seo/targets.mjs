// Цель публикации сайта (site.target): типы, проверка настроек, миграция старого `cms`, checksum и HMAC.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const targetTypes = {
  'wp-posts': 'WordPress · записи (post)',
  'wp-cpt-existing': 'WordPress · существующий тип записей',
  'wp-plugin': 'WordPress · плагин AMP Content',
  'modx-parent': 'MODX · раздел-родитель',
  'static-dir': 'Статический сайт · каталог раздела',
  hook: 'Свой хук (любая CMS)',
};
export const targetLabel = (type) => targetTypes[type] || 'Не настроена (тестовая публикация)';

// Транспорт без SSH: REST плагина и HTTP-приёмник хука.
export const httpTransport = (target) => (target.type === 'wp-plugin' && target.settings.transport === 'rest') || (target.type === 'hook' && target.settings.transport === 'http');
export const needsSecret = httpTransport;

export function cmsOf(type) {
  if (String(type).startsWith('wp-')) return 'wordpress';
  if (type === 'modx-parent') return 'modx';
  if (type === 'hook') return 'hook';
  return 'static';
}

// Старый `cms` → цель. Настройки MODX/WP раньше лежали в SSH-подключении.
export function migrateCms(cms, sshSettings = {}, articlesPath = '/blog/') {
  const pick = (names) => Object.fromEntries(names.filter((name) => sshSettings[name]).map((name) => [name, String(sshSettings[name])]));
  if (cms === 'modx') return { type: 'modx-parent', settings: pick(['parentId', 'templateId', 'coverTv', 'php']) };
  if (cms === 'wordpress') return { type: 'wp-posts', settings: pick(['wp']) };
  return { type: 'static-dir', settings: { dir: articlesPath || '/blog/' } };
}

const relPath = /^\/[\w\-./]*$/;
const fields = {
  'wp-posts': { category: /^[\w\-а-яё ]{1,100}$/i, tags: /^[\w\-а-яё ,]{1,300}$/i, wp: /^[\w\-./~]{1,200}$/ , featured: /^(cover|hero|none)$/, heroInContent: /^(yes|no)$/ },
  'wp-cpt-existing': { postType: /^[a-z0-9_-]{1,20}$/, taxonomy: /^[a-z0-9_-]{1,32}$/, term: /^[\w\-а-яё ]{1,100}$/i, template: /^[\w\-./]{1,120}$/, wp: /^[\w\-./~]{1,200}$/ , featured: /^(cover|hero|none)$/, heroInContent: /^(yes|no)$/ },
  'wp-plugin': { transport: /^(rest|cli)$/, restUrl: /^https?:\/\/\S{3,300}$/, sectionSlug: /^[a-z0-9-]{1,60}$/, wp: /^[\w\-./~]{1,200}$/ , featured: /^(cover|hero|none)$/, heroInContent: /^(yes|no)$/ },
  'modx-parent': { parentId: /^\d{1,9}$/, templateId: /^\d{1,9}$/, coverTv: /^[\w-]{1,50}$/, php: /^[\w\-./~]{1,200}$/ },
  'static-dir': { dir: relPath, templateFrom: relPath },
  // Команда хука: путь и аргументы без метасимволов оболочки (запускается как `<command> publish`).
  hook: { transport: /^(ssh|http)$/, command: /^[\w\-./~]+( [\w\-./=~]+){0,5}$/, url: /^https:\/\/\S{3,300}$/ },
};
const messages = {
  category: 'Рубрика — слаг или название.', tags: 'Метки — через запятую.', wp: 'Путь к wp-cli — без пробелов и спецсимволов.',
  postType: 'Тип записей — латиница, например service или article.', taxonomy: 'Таксономия — латиница.', term: 'Термин — слаг или название.', template: 'Шаблон — имя файла темы.',
  transport: 'Выберите способ передачи.', restUrl: 'Адрес REST плагина — https://сайт/wp-json/amp-content/v1.', sectionSlug: 'Слаг раздела — латиница и дефис, например stati.',
  parentId: 'ID раздела-родителя MODX — число.', templateId: 'ID шаблона — число.', coverTv: 'TV обложки — латиница.', php: 'Путь к php — без пробелов.',
  dir: 'Каталог раздела — путь от корня сайта, например /blog/.', templateFrom: 'Путь к статье-образцу от корня сайта, например /blog/statya/index.html.',
  featured: 'Изображение записи: обложка, картинка главного экрана или не ставить.', heroInContent: 'Картинка в начале статьи: да или нет.',
  command: 'Команда хука — путь к исполняемому файлу и аргументы без кавычек и спецсимволов.', url: 'Адрес приёмника — https://…',
};

export function targetInput(type, settings = {}, fail) {
  if (type === '' || type === null) return { type: '', settings: {} };
  if (!targetTypes[type]) fail(400, 'Неизвестный тип цели публикации.');
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) fail(400, 'Некорректные настройки цели публикации.');
  const value = {};
  for (const [name, pattern] of Object.entries(fields[type])) {
    const raw = settings[name];
    if (raw === undefined || raw === null || raw === '') continue;
    let text = String(raw).trim();
    if ((name === 'dir' || name === 'templateFrom') && !text.startsWith('/')) text = `/${text}`;
    if (!pattern.test(text) || text.includes('..')) fail(400, messages[name]);
    value[name] = text;
  }
  if (type === 'wp-cpt-existing' && !value.postType) fail(400, 'Выберите тип записей сайта.');
  if (type === 'wp-plugin') {
    value.transport ||= 'cli';
    if (value.transport === 'rest' && !value.restUrl) fail(400, messages.restUrl);
  }
  if (type === 'modx-parent' && !value.parentId) fail(400, 'Выберите раздел-родитель MODX.');
  if (type === 'static-dir') {
    value.dir = `/${(value.dir || '/blog/').replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');
  }
  if (type === 'hook') {
    if (!value.transport) fail(400, messages.transport);
    if (value.transport === 'ssh' && !value.command) fail(400, messages.command);
    if (value.transport === 'http' && !value.url) fail(400, messages.url);
  }
  return { type, settings: value };
}

// Checksum текста на сайте: sha256 от нормализованного HTML (CRLF→LF, пробельные серии → один пробел, trim).
export const normalizeContent = (html) => String(html ?? '').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
export const checksum = (html) => createHash('sha256').update(normalizeContent(html), 'utf8').digest('hex');

// Подпись запросов к плагину и приёмнику хука (docs/integration/HOOK_CONTRACT.md):
// X-AMP-Timestamp, X-AMP-Nonce, X-AMP-Signature = sha256=<hex HMAC-SHA256(secret, "<ts>.<nonce>.<METHOD> <route>\n<body>")>.
// route — маршрут плагина (/articles, /articles/<ampId>, /ping) или "hook" для приёмника хука; body у GET — пустой.
// Приёмник запоминает nonce на время окна (300 с) и отклоняет повтор.
export const canonical = ({ timestamp, nonce, method, route, body = '' }) => `${timestamp}.${nonce}.${String(method).toUpperCase()} ${route}\n${body}`;
export const sign = (secret, parts) => `sha256=${createHmac('sha256', String(secret)).update(canonical(parts)).digest('hex')}`;
export const newNonce = () => randomBytes(16).toString('hex');
export function verify(secret, parts, signature, now = Date.now(), skew = 300) {
  const ts = Number(parts.timestamp);
  if (!secret || !Number.isInteger(ts) || Math.abs(now / 1000 - ts) > skew || !/^[\w-]{16,64}$/.test(String(parts.nonce || ''))) return false;
  const expected = Buffer.from(sign(secret, { ...parts, timestamp: ts }));
  const given = Buffer.from(String(signature || ''));
  return expected.length === given.length && timingSafeEqual(expected, given);
}
