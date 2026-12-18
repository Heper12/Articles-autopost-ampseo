// Модуль «Статьи для сайта»: обзор сайта, очередь на утверждение, опубликованное, доступы.
// Подключается из app.js через import('./seo.js') и получает общие функции через init(ctx).
// Для проверки вёрстки без бэкенда: docs/dev/seo-mock.js (подключается только в тестах, см. файл).

let ctx;
const S = {
  data: null, tab: 'clusters', tabRows: {}, showAll: false, linksUrl: '',
  articles: [], current: '', article: null, scope: 'one', target: 'both', note: '', kwOpen: false,
  ssh: { path: '', entries: null, file: null, output: null },
  watch: new Set(), timer: 0,
};

export const views = {
  'seo-overview': 'Обзор сайта',
  'seo-review': 'На утверждении',
  'seo-published': 'Опубликовано',
  'seo-settings': 'Доступы и настройки',
  'seo-ai': 'ИИ и ключи',
  'seo-feedback': 'Улучшения сервиса',
};
// Скачивание WP-плагина и правила для верстальщика (раздаёт сервер кабинета).
const WP_PLUGIN_URL = '/api/seo/wp-plugin/amp-content.zip';
const WP_RULES_URL = '/api/seo/wp-plugin/rules';
// Пошаговые инструкции «Как подключить …» для карточек подключений.
const HOWTO = {
  metrika: ['Откройте <a href="https://oauth.yandex.ru/client/new" target="_blank" rel="noopener">oauth.yandex.ru</a> и создайте приложение для веб-сервисов с доступом к статистике Яндекс Метрики.', 'Получите OAuth-токен для этого приложения под логином, у которого есть доступ к счётчику.', 'Номер счётчика возьмите в списке счётчиков Метрики.', 'Вставьте номер и токен, нажмите «Сохранить», затем «Проверить».'],
  gsc: ['В Google Cloud создайте сервис-аккаунт и скачайте JSON-ключ.', 'Включите в проекте Google Search Console API.', 'В Search Console: «Настройки» → «Пользователи и разрешения» → добавьте e-mail сервис-аккаунта.', 'Укажите ресурс так же, как в Search Console: <code>https://site.ru/</code> или <code>sc-domain:site.ru</code>.', 'Вставьте JSON целиком, сохраните и проверьте.'],
  webmaster: ['Создайте OAuth-приложение Яндекса с доступом к данным Вебмастера (можно то же, что для Метрики).', 'Получите токен под логином, к которому добавлен сайт в Вебмастере.', 'ID сайта — вида <code>https:site.ru:443</code>, он есть в адресе страницы сайта в Вебмастере.', 'ID пользователя можно не заполнять — сервис определит его сам.'],
  topvisor: ['В Топвизоре откройте «Профиль» → «API» и скопируйте User ID и API-ключ.', 'Вставьте их ниже и нажмите «Загрузить проекты».', 'Выберите проект и регионы (поисковик + регион), позиции которых читать.', 'Сохраните и нажмите «Проверить». Сервис только читает собранную историю — проверку позиций (платную) запускаете вы в Топвизоре.'],
  wordstat: ['В <a href="https://console.yandex.cloud/" target="_blank" rel="noopener">консоли Yandex Cloud</a> выберите каталог. Его ID (folderId, вида <code>b1g…</code>) — на странице каталога, рядом с названием.', 'Каталог → «Сервисные аккаунты» → «Создать»: назначьте роль <code>search-api.webSearch.user</code>.', 'Откройте сервисный аккаунт → «Создать новый ключ» → «API-ключ», область действия <code>yc.search-api.execute</code>. Скопируйте секрет — он показывается один раз.', 'Ниже вставьте folderId и API-ключ (тип ключа — «API-ключ»). IAM-токен тоже подходит, но живёт 12 часов.', 'Регионы спроса — ID через запятую (225 — Россия, 213 — Москва). Пусто — весь мир.', 'Сохраните и нажмите «Проверить».'],
  ssh: ['Узнайте у хостинга адрес сервера, порт (обычно 22) и пользователя.', 'Лучше вход по ключу: создайте пару командой <code>ssh-keygen -t ed25519</code> и добавьте публичную часть в <code>~/.ssh/authorized_keys</code> на сервере.', 'Вставьте приватный ключ целиком, вместе со строками BEGIN и END.', 'Нажмите «Сохранить», затем «Проверить».', 'В блоке «Сайт» укажите корень сайта на сервере.'],
};
const howto = (title, steps, open = false) => `<details class="howto"${open ? ' open' : ''}><summary>${title}</summary><div class="howto-body"><ol class="steps">${steps.map((t) => `<li>${t}</li>`).join('')}</ol></div></details>`;
const TARGET_TYPES = [
  ['wp-posts', 'WordPress · Записи', 'Стандартные записи с рубрикой и метками. Подходит, если записи сайта не заняты под другое.'],
  ['wp-cpt-existing', 'WordPress · Существующий тип записей', 'Тип записей, который уже есть на сайте, например «Статьи» из темы.'],
  ['wp-plugin', 'WordPress · Плагин AMP Content', 'Отдельный раздел (/stati/, /poleznoe/) через наш плагин, когда записи заняты. Поля статьи защищены, правки на сайте отслеживаются.'],
  ['modx-parent', 'MODX · Раздел-родитель', 'Статьи создаются ресурсами внутри выбранного раздела, с нужным шаблоном.'],
  ['static-dir', 'Статический сайт · Каталог', 'HTML-страницы в каталоге раздела, оформление берётся с существующей статьи.'],
  ['hook', 'Свой обработчик (любая CMS)', 'Сервис вызывает вашу команду по SSH или отправляет POST на приёмник с подписью HMAC.'],
];
const TARGET_LABEL_BY_TYPE = Object.fromEntries(TARGET_TYPES.map(([id, t]) => [id, t]));
// Поля настроек цели: [имя, подпись, тип, подсказка-плейсхолдер, обязательное, условие показа]
const TARGET_FIELDS = {
  'wp-posts': [['category', 'Рубрика (слаг)', 'text', 'stati'], ['tags', 'Метки через запятую', 'text', 'seo, советы'], ['wp', 'Путь к WP-CLI', 'text', 'wp'], ['featured', 'Изображение записи (featured)', 'select:cover=Обложка|hero=Картинка главного экрана|none=Не ставить'], ['heroInContent', 'Картинка главного экрана в начале статьи', 'select:no=Не вставлять|yes=Вставлять']],
  'wp-cpt-existing': [['postType', 'Тип записей', 'text', 'article', true], ['taxonomy', 'Таксономия', 'text', 'article_category'], ['term', 'Термин (слаг)', 'text', 'poleznoe'], ['wp', 'Путь к WP-CLI', 'text', 'wp'], ['featured', 'Изображение записи (featured)', 'select:cover=Обложка|hero=Картинка главного экрана|none=Не ставить'], ['heroInContent', 'Картинка главного экрана в начале статьи', 'select:no=Не вставлять|yes=Вставлять']],
  'wp-plugin': [['transport', 'Как передавать статьи', 'transport:rest|REST API плагина|cli|WP-CLI по SSH', '', true], ['restUrl', 'Адрес REST API плагина', 'url', 'https://site.ru/wp-json/amp-content/v1', true, 'transport=rest'], ['sectionSlug', 'Слаг раздела', 'text', 'stati'], ['wp', 'Путь к WP-CLI', 'text', 'wp', false, 'transport=cli'], ['featured', 'Изображение записи (featured)', 'select:cover=Обложка|hero=Картинка главного экрана|none=Не ставить'], ['heroInContent', 'Картинка главного экрана в начале статьи', 'select:no=Не вставлять|yes=Вставлять']],
  'modx-parent': [['parentId', 'ID раздела-родителя', 'number', '12', true], ['templateId', 'ID шаблона статьи', 'number', '3'], ['coverTv', 'TV обложки', 'text', 'image'], ['php', 'Путь к PHP', 'text', 'php']],
  'static-dir': [['dir', 'Каталог раздела от корня сайта', 'text', '/blog/', true], ['templateFrom', 'Шаблон: путь к существующей статье', 'text', '/blog/old/index.html']],
  hook: [['transport', 'Способ вызова', 'transport:ssh|Команда по SSH|http|POST на приёмник', '', true], ['command', 'Команда на сервере', 'text', '/home/user/amp-hook', true, 'transport=ssh'], ['url', 'Адрес приёмника (https)', 'url', 'https://site.ru/amp-receiver.php', true, 'transport=http']],
};
const TARGET_SECRET = { 'wp-plugin': ['Токен плагина', 'transport=rest'], hook: ['HMAC-секрет', 'transport=http'] };
const STEPS = [['access', 'Сайт и доступ'], ['target', 'Цель публикации'], ['sources', 'Источники данных'], ['mode', 'Режим']];

// Поля подключений. Подсказки строятся от домена проекта (d).
const KINDS = [
  { kind: 'metrika', name: 'Яндекс Метрика', note: 'Сервис только читает статистику и ничего не меняет в счётчике.', fields: (d) => [['counterId', 'Номер счётчика', 'text', '12345678']], secret: ['OAuth-токен', 'password'] },
  { kind: 'gsc', name: 'Google Search Console', note: 'Ресурс в формате https://site.ru/ или sc-domain:site.ru.', fields: (d) => [['siteUrl', 'Ресурс', 'text', `https://${d}/`]], secret: ['Токен или JSON сервис-аккаунта', 'textarea'] },
  { kind: 'webmaster', name: 'Яндекс Вебмастер', note: '', fields: (d) => [['userId', 'ID пользователя (необязательно)', 'text', ''], ['hostId', 'ID сайта', 'text', `https:${d}:443`]], secret: ['OAuth-токен', 'password'] },
  { kind: 'topvisor', name: 'Топвизор', note: 'Сервис только читает уже собранные позиции. Проверку позиций запускаете вы в Топвизоре.', fields: () => [['userId', 'User ID', 'text', '123456'], ['projectId', 'ID проекта', 'text', ''], ['regionIndexes', 'Индексы регионов (через запятую)', 'text', '1,2']], secret: ['API-ключ', 'password'] },
  { kind: 'wordstat', name: 'Вордстат (Yandex Search API)', note: 'Спрос по фразам через Yandex Cloud Search API. Без него спрос будет примерным.', fields: () => [['folderId', 'ID каталога (folderId)', 'text', 'b1g…'], ['keyType', 'Тип ключа', 'select:api-key=API-ключ сервисного аккаунта|iam=IAM-токен', ''], ['regions', 'Регионы спроса (ID через запятую)', 'text', '225 — Россия; пусто — весь мир']], secret: ['Ключ', 'password'] },
  { kind: 'ssh', name: 'SSH-доступ к сайту', note: 'Через SSH сервис выкладывает статьи и картинки.', fields: (d) => [['host', 'Хост', 'text', d], ['port', 'Порт', 'number', '22'], ['username', 'Пользователь', 'text', 'deploy']], secret: null },
];
// Дополнительные поля SSH под CMS сайта (хранятся в settings ssh).
const CMS_FIELDS = {
  modx: [['parentId', 'ID раздела статей в MODX', 'number', '12'], ['templateId', 'ID шаблона статьи', 'number', '3'], ['coverTv', 'TV обложки (необязательно)', 'text', 'image'], ['php', 'Путь к PHP (необязательно)', 'text', 'php']],
  wordpress: [['wp', 'Путь к WP-CLI (необязательно)', 'text', 'wp']],
  static: [],
};
const kindName = Object.fromEntries(KINDS.map((k) => [k.kind, k.name]));
const SOURCE_ROWS = [['crawl', 'Обход сайта'], ['metrika', 'Яндекс Метрика'], ['gsc', 'Google Search Console'], ['webmaster', 'Яндекс Вебмастер'], ['topvisor', 'Топвизор'], ['wordstat', 'Вордстат'], ['ssh', 'SSH']];
const CLUSTER_STATUS = { need_article: ['Нужна статья', 'need'], strengthen: ['Усилить статьёй', 'strengthen'], covered: ['Закрыт', 'covered'], planned: ['В плане', 'planned'], in_review: ['На утверждении', 'review'], published: ['Статья вышла', 'covered'], rejected: ['Отклонён', 'planned'] };
const PAGE_KIND = { home: 'Главная', service: 'Услуга', article: 'Статья', category: 'Раздел', other: 'Другое' };
const CMS = { static: 'Статический HTML', modx: 'MODX Revolution', wordpress: 'WordPress', hook: 'Другая CMS (свой обработчик)' };
const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const TABS = [['clusters', 'Кластеры и спрос'], ['positions', 'Позиции'], ['structure', 'Структура'], ['links', 'Перелинковка'], ['backlinks', 'Внешние ссылки']];
const TARGETS = [['text', 'Текст'], ['images', 'Картинки'], ['both', 'Текст и картинки']];
const TARGET_LABEL = { text: 'текст', images: 'картинки', both: 'текст и картинки', manual: 'ручная правка' };
const ROWS_LIMIT = 40;
const QUEUE = ['generating', 'review'];

const num = new Intl.NumberFormat('ru');
const safe = (v) => ctx.safe(v);
const icon = (n) => ctx.icon(n);
const pid = () => ctx.state.projectId;
const n = (v) => (v === undefined || v === null || v === '' ? '—' : num.format(v));
const dash = '<span class="seo-dim" aria-label="нет">—</span>';
const plural = (c, one, few, many) => { const m10 = c % 10, m100 = c % 100; return `${num.format(c)} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`; };
const isGenFail = (a) => a?.status === 'failed' && a.failedPhase === 'generate';
const isPubFail = (a) => a?.status === 'failed' && a.failedPhase !== 'generate';
const inQueue = (a) => QUEUE.includes(a.status) || isGenFail(a);
// Техническое имя переменной окружения пользователю не нужно.
// Сообщения пользователю: без двойных точек на стыке текста ошибки и нашей фразы.
const notify = (message) => ctx.notify(String(message).replace(/([.!?…])\.+/g, '$1').replace(/\.\s*\./g, '.'));
const clause = (text) => human(text).trim().replace(/[.\s]+$/, '');
const human = (text) => String(text || '').replace(/\s*\(SEO_[A-Z_]+=\w+\)/g, '').replace(/SEO_DEMO=1/g, 'демо-режим');

const zone = () => S.data?.site?.timeZone || ctx.currentProject()?.time_zone || 'Europe/Moscow';
function when(value, opts = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) {
  if (!value) return '';
  // 'ГГГГ-ММ-ДДTЧЧ:ММ' без пояса — уже стеночное время проекта, не пересчитываем
  const wall = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(value);
  if (wall) return new Intl.DateTimeFormat('ru', { ...opts, timeZone: 'UTC' }).format(new Date(Date.UTC(+wall[1], +wall[2] - 1, +wall[3], +wall[4], +wall[5])));
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru', { ...opts, timeZone: zone() }).format(date);
}

const api = (path, method = 'GET', data) => (window.__seoMock || ctx.api)(path, method, data);
const P = (rest = '') => `/seo/projects/${pid()}${rest}`;
const imageUrl = (img) => img.url || `/api/seo/images/${encodeURIComponent(img.id)}`;

// ---------- данные (API отдаёт camelCase)
const site = () => ({ domain: '', articlesPath: '/blog/', cms: 'static', webRoot: '', mode: 'review', perWeek: 3, publishDays: [1, 3, 5], publishTime: '10:00', enabled: false, guidelines: '', nextSlots: [], ...(S.data?.site || {}) });
const normArticle = (a = {}) => ({ keywords: [], links: [], images: [], history: [], refinements: [], ...a, clusterName: a.clusterName || a.cluster?.name || '' });
const normCluster = (c = {}) => ({ queries: [], demand: 0, ...c });
const conn = (kind) => S.data?.connections?.find((c) => c.kind === kind && c.status !== 'off');
const connAny = (kind) => S.data?.connections?.find((c) => c.kind === kind);
const domain = () => site().domain || (ctx.currentProject()?.link || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const phDomain = () => domain() || 'example.ru';
const summary = () => S.data?.analysis?.summary || {};
const hasAnalysis = () => S.data?.analysis?.status === 'ready' || Boolean(S.data?.analysis?.summary?.clusters);
const isDemo = () => Boolean(S.data?.demo) || ['demo', 'mixed'].includes(S.data?.analysis?.source);
const srcLabel = (kind, label) => ({ demo: `${label} (демо)`, off: `${label} (не подключено)` }[summary().sources?.[kind]] || label);

function absUrl(url) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('//')) return `https:${url}`;
  const d = domain();
  return d ? `https://${d}${url.startsWith('/') ? '' : '/'}${url}` : '';
}
function pathLink(url) {
  if (!url) return dash;
  const href = absUrl(url);
  const label = url.replace(/^https?:\/\/[^/]+/, '') || '/';
  return href ? `<a href="${safe(href)}" target="_blank" rel="noopener" title="${safe(label)}">${safe(label)}</a>` : safe(label);
}
// HTML статьи уже санитизирован сервером. Здесь только делаем ссылки абсолютными на домен сайта,
// чтобы клик из превью не уводил из кабинета.
function articleHtml(html) {
  const t = document.createElement('template');
  t.innerHTML = html || '';
  for (const a of t.content.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (href.startsWith('#')) continue;
    const abs = absUrl(href);
    if (abs) { a.setAttribute('href', abs); a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); } else a.removeAttribute('href');
  }
  for (const img of t.content.querySelectorAll('img')) img.setAttribute('loading', 'lazy');
  return t.innerHTML;
}

// ---------- общие блоки
const loadingMarkup = (title) => `<header class="page-head"><div><h1 tabindex="-1">${safe(title)}</h1><p class="lede">Загружаем…</p></div></header><div class="seo-skeleton" role="status" aria-label="Загружаем данные"><div class="skeleton sk-96"></div><div class="skeleton sk-320"></div></div>`;
const errorMarkup = (error, action) => `<div class="panel seo-error" role="alert"><p class="error">${safe(error.message || error)}</p><button type="button" class="btn small" data-action="${action}">Повторить</button></div>`;
function demoBanner() {
  if (!isDemo()) return '';
  const link = ctx.state.view === 'seo-settings' ? '' : '<button type="button" class="btn small" data-action="seo-settings">Подключить доступы</button>';
  return `<div class="seo-demo" role="note"><span class="seo-demo-tag">Демо-данные</span><p>Часть источников не подключена или недоступна, поэтому цифры примерные и к сайту не относятся.</p>${link}</div>`;
}
const badge = (label, tone) => `<span class="seo-badge ${tone}">${safe(label)}</span>`;
function failedBanner() {
  const failed = S.articles.filter(isPubFail);
  if (!failed.length || ctx.state.view === 'seo-published') return '';
  const first = failed[0];
  return `<div class="seo-failbar" role="alert"><p><strong>${failed.length === 1 ? 'Статья не опубликована' : `Не опубликовано: ${failed.length}`}.</strong> «${safe(first.title)}»: ${safe(human(first.error) || 'ошибка публикации')}</p><button type="button" class="btn small" data-action="seo-published">Открыть «Опубликовано»</button></div>`;
}

export function page(view) {
  return loadingMarkup(views[view]);
}

function paint(view, key, html, focus) {
  if (key !== ctx.state.key || ctx.state.view !== view) return false;
  // Опрос статуса: если разметка не изменилась — ничего не перерисовываем (без мигания и прыжков).
  if (S.polling && S.painted === `${view}|${key}|${html}`) return true;
  S.painted = `${view}|${key}|${html}`;
  const scroll = window.scrollY;
  const active = document.activeElement;
  const restore = active && ctx.workspace.contains(active) ? (active.dataset.action ? `[data-action="${active.dataset.action}"]${active.dataset.id ? `[data-id="${CSS.escape(active.dataset.id)}"]` : ''}` : active.id ? `#${CSS.escape(active.id)}` : '') : '';
  ctx.workspace.innerHTML = html;
  if (focus) ctx.workspace.querySelector(focus)?.focus();
  else { if (restore) ctx.workspace.querySelector(restore)?.focus({ preventScroll: true }); window.scrollTo(0, scroll); }
  return true;
}

function stopPoll() { clearTimeout(S.timer); S.timer = 0; }
function poll(view, key, fn, ms = 3500) {
  stopPoll();
  S.timer = setTimeout(async () => {
    if (key !== ctx.state.key || ctx.state.view !== view) return;
    if (document.hidden || ctx.dialog.open) return poll(view, key, fn, ms);
    S.polling = true;
    try { await fn(); } catch { poll(view, key, fn, ms * 2); } finally { S.polling = false; }
  }, ms);
}

export function updateCount(counts = {}) {
  const set = (selector, value, label, aria) => {
    const el = document.querySelector(selector);
    if (!el) return;
    el.textContent = value;
    el.hidden = !value;
    el.closest('button')?.setAttribute('aria-label', value ? aria : label);
  };
  const review = Number(counts.review || 0);
  const failed = Number(counts.failedPublish || 0);
  set('[data-seo-count]', review, 'На утверждении', `На утверждении: ${review}`);
  set('[data-seo-failcount]', failed, 'Опубликовано', `Опубликовано, ошибок публикации: ${failed}`);
}

async function loadProject() {
  S.data = await api(P());
  updateCount(S.data?.counts);
  return S.data;
}

export async function load(view, key, focus) {
  stopPoll();
  try {
    if (view === 'seo-overview') return await loadOverview(key, focus);
    if (view === 'seo-review') return await loadReview(key, focus);
    if (view === 'seo-published') return await loadPublished(key, focus);
    if (view === 'seo-settings') return await loadSettings(key, focus);
    if (view === 'seo-ai') return await loadAi(key, focus);
    if (view === 'seo-feedback') return await loadFeedback(key, focus);
  } catch (error) {
    paint(view, key, `<header class="page-head"><div><h1 tabindex="-1">${safe(views[view])}</h1></div></header>${errorMarkup(error, view)}`);
  }
}
const reload = (focus) => load(ctx.state.view, ctx.state.key, focus);

// ---------- диалог подтверждения: Promise<FormData|null>
let confirmResolve = null;
function confirmDialog({ title, body, confirm, danger = false }) {
  return new Promise((resolve) => {
    confirmResolve?.(null);
    confirmResolve = resolve;
    ctx.dialog.innerHTML = `<form data-seo-form="confirm" class="seo-confirm"><header class="dialog-head"><h2 class="section-title" id="dialog-title">${title}</h2>${ctx.closeButton()}</header>
      <div class="dialog-body">${body}</div>
      <footer class="dialog-foot"><button type="button" class="btn" data-action="close">Отмена</button><button type="submit" class="btn ${danger ? 'seo-danger-solid' : 'primary'}">${confirm}</button></footer></form>`;
    if (!ctx.dialog.open) ctx.dialog.showModal();
    ctx.dialog.querySelector('[type="submit"]').focus();
    // Событие close от предыдущего окна (например, листа «Ещё») может прийти уже после открытия этого — пропускаем его.
    const onClose = () => {
      if (ctx.dialog.open) return;
      ctx.dialog.removeEventListener('close', onClose);
      if (confirmResolve === resolve) { confirmResolve = null; resolve(null); }
    };
    ctx.dialog.addEventListener('close', onClose);
  });
}

async function publishTarget(articleId) {
  try { return await api(P(`/publish-target${articleId ? `?articleId=${encodeURIComponent(articleId)}` : ''}`)); } catch { return null; }
}
function targetMarkup(t) {
  if (!t) return '<p class="seo-warnbox">Не удалось узнать, куда уйдёт статья. Проверьте SSH в «Доступах и настройках».</p>';
  if (t.mode === 'ssh' && !t.blocked) return `<p class="seo-okbox">Статья уйдёт на сайт по SSH: <strong>${safe(t.host || domain())}</strong>.</p>`;
  if (t.mode === 'http' && !t.blocked) return `<p class="seo-okbox">Статья уйдёт на сайт через ${t.targetType === 'hook' ? 'ваш приёмник (HTTP)' : 'REST API плагина'}: <strong>${safe(t.host || domain())}</strong>.</p>`;
  const why = human(t.blocked || t.reason);
  return `<p class="seo-warnbox"><strong>Тестовая публикация.</strong> Страница сохранится в кабинете, на сайт ничего не уйдёт.${why ? ` Причина: ${safe(clause(why))}.` : ''}</p>`;
}
const targetLabel = (t, real, test) => (['ssh', 'http'].includes(t?.mode) && !t.blocked ? real : test);

// ================= ОБЗОР САЙТА
async function loadOverview(key, focus) {
  const [, list, covered] = await Promise.all([loadProject(), api(P('/articles')).catch(() => []), api(P('/covered')).catch(() => [])]);
  if (key !== ctx.state.key) return;
  S.articles = list.map(normArticle);
  S.covered = covered;
  const analysis = S.data.analysis;
  if (analysis?.status === 'ready') await loadTab(S.tab).catch((error) => { S.tabRows[S.tab] = { error }; });
  paint('seo-overview', key, overviewMarkup(), focus);
  void loadBalances(key);
  if (analysis?.status === 'running') {
    const check = async () => {
      const next = await api(P('/analysis'));
      if (key !== ctx.state.key) return;
      if (next?.status === 'running') return poll('seo-overview', key, check, 3000);
      S.tabRows = {};
      await loadOverview(key);
      if (next?.status === 'ready') notify('Анализ готов.');
      if (next?.status === 'failed') notify('Анализ не удался.');
    };
    poll('seo-overview', key, check, 3000);
  }
}

function planButton(primary = false) {
  if (hasAnalysis()) return `<button type="button" class="btn${primary ? ' primary' : ''}" data-action="seo-plan">${icon('spark')} Подобрать темы</button>`;
  return `<span class="seo-plan-wrap"><button type="button" class="btn${primary ? ' primary' : ''}" disabled aria-describedby="seo-plan-hint">${icon('spark')} Подобрать темы</button><span class="hint" id="seo-plan-hint">Сначала запустите анализ</span></span>`;
}

function overviewMarkup() {
  const st = site();
  const d = domain();
  const a = S.data.analysis;
  const sm = summary();
  if (!d) {
    return `<header class="page-head"><div><h1 tabindex="-1">Обзор сайта</h1><p class="lede">Укажите домен сайта, раздел статей и доступы, чтобы запустить анализ.</p></div></header>
      <div class="panel seo-empty"><span class="seo-empty-icon" aria-hidden="true">${icon('globe')}</span><div><h2 class="section-title">Сайт ещё не настроен</h2><p class="hint">Нужен домен и хотя бы один источник данных. Без доступов сервис покажет демо-данные.</p></div><button type="button" class="btn primary" data-action="seo-settings">Настроить сайт</button></div>`;
  }
  const facts = a?.finishedAt
    ? [`Анализ ${when(a.finishedAt, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`, sm.pages != null && plural(sm.pages, 'страница', 'страницы', 'страниц'), sm.queries != null && `${plural(sm.queries, 'запрос', 'запроса', 'запросов')} в ядре`, `раздел статей ${st.articlesPath}`].filter(Boolean).join(' · ')
    : `Анализ ещё не запускали · раздел статей ${st.articlesPath}`;
  const running = a?.status === 'running';
  const head = `<header class="page-head seo-head"><div><h1 tabindex="-1">${safe(d)}</h1><p class="lede">${safe(facts)}</p></div>
    <div class="seo-actions">${running ? `<button type="button" class="btn" disabled>${icon('spark')} Подобрать темы</button>` : planButton()}<button type="button" class="btn primary" data-action="seo-analyze" ${running ? 'disabled' : ''}>${running ? 'Анализ идёт…' : 'Запустить анализ'}</button></div></header>`;
  let status = '';
  if (running) status = `<div class="panel seo-progress" role="status"><div class="progress-line"><strong>Анализируем сайт</strong><span>Обход страниц, запросы, позиции и спрос</span></div><progress aria-label="Анализ сайта"></progress><p class="hint">Можно уйти со страницы — анализ продолжится.</p></div>`;
  if (a?.status === 'failed') status = `<div class="panel seo-error" role="alert"><p class="error">Анализ не удался${a.error ? `: ${safe(human(a.error))}` : '.'}</p><button type="button" class="btn small" data-action="seo-analyze">Запустить заново</button></div>`;
  const counts = S.data.counts || {};
  const metrics = `<div class="seo-metrics">
      <div class="panel seo-metric"><p class="seo-metric-label">Запросов в ТОП-10</p><p class="seo-metric-value">${sm.sources?.topvisor === 'off' ? '—' : n(sm.top10)}</p><p class="seo-metric-note">${sourceNote('topvisor', 'Топвизор')}${sm.positionsDate ? `, проверка ${safe(when(sm.positionsDate, { day: 'numeric', month: 'short' }))}` : ''}</p></div>
      <div class="panel seo-metric"><p class="seo-metric-label">Кластеров без страницы</p><p class="seo-metric-value">${n(sm.needArticle)}</p><p class="seo-metric-note">Спрос есть, посадочной нет</p></div>
      <div class="panel seo-metric"><p class="seo-metric-label">Органический трафик, 30 дней</p><p class="seo-metric-value">${n(sm.traffic30d)}</p><p class="seo-metric-note">${sm.sources?.metrika === 'off' && sm.sources?.gsc === 'off' ? 'Метрика и Search Console не подключены' : `${sourceNote('metrika', 'Метрика')} + ${sourceNote('gsc', 'Search Console')}`}</p></div>
      <div class="panel seo-metric accent"><p class="seo-metric-label">Статей на утверждении</p><p class="seo-metric-value">${n(counts.review || 0)}</p><button type="button" class="btn text small seo-metric-link" data-action="seo-review">Открыть очередь ${icon('arrow')}</button></div>
    </div>`;
  const analysisCard = a?.status === 'ready' || a?.summary?.clusters
    ? analysisPanel()
    : `<section class="panel seo-analysis"><div class="seo-card-head"><h2 class="section-title">Анализ сайта</h2></div><div class="seo-empty">${running ? '<p class="hint">Таблицы появятся, когда анализ закончится.</p>' : '<p class="hint">Запустите анализ: сервис соберёт структуру, перелинковку, запросы и позиции, сравнит их со спросом.</p><button type="button" class="btn primary small" data-action="seo-analyze">Запустить анализ</button>'}</div></section>`;
  const tvWarn = summary().sources?.topvisor === 'empty' ? '<p class="seo-warnbox seo-gap" role="status">В Топвизоре ещё не было проверок позиций — позиции не учитываются. Запустите проверку в Топвизоре сами (сервис её не запускает).</p>' : '';
  return `${head}${demoBanner()}${failedBanner()}${tvWarn}${status}${metrics}<div class="seo-columns"><div class="seo-main-col">${analysisCard}${coveredPanel()}</div><div class="seo-side">${publicationForm()}${balancesPanel()}${sourcesPanel()}</div></div>`;
}

function sourceNote(kind, label) {
  const src = summary().sources?.[kind];
  if (src === 'demo') return `${label} · демо`;
  if (src === 'off') return `${label}: не подключено`;
  if (src === 'empty') return `${label}: ещё не было проверок позиций`;
  if (src === 'error') return `${label}: недоступен, без него`;
  return label;
}

async function loadTab(tab) {
  if (S.tabRows[tab] && !S.tabRows[tab].error) return;
  if (tab === 'backlinks') { S.tabRows.backlinks = { rows: summary().backlinks?.domains || [] }; return; }
  if (tab === 'clusters' || tab === 'positions') {
    const rows = S.tabRows.clusters?.rows || (await api(P('/clusters'))).map(normCluster);
    S.tabRows.clusters = { rows };
    if (tab === 'positions') {
      const qs = rows.filter((c) => c.status !== 'rejected').flatMap((c) => c.queries.map((q) => ({ ...q, cluster: c.name })));
      qs.sort((x, y) => (x.position ?? 999) - (y.position ?? 999) || (y.freq || 0) - (x.freq || 0));
      S.tabRows.positions = { rows: qs };
    }
  } else if (tab === 'structure' || tab === 'links') {
    const rows = S.tabRows.structure?.rows || await api(P('/pages'));
    S.tabRows.structure = { rows };
    if (tab === 'links') {
      const sorted = [...rows].sort((x, y) => (y.inlinks || 0) - (x.inlinks || 0));
      if (!S.linksUrl && sorted[0]) S.linksUrl = sorted[0].url;
      const links = S.linksUrl ? await api(P(`/links?url=${encodeURIComponent(S.linksUrl)}`)) : [];
      S.tabRows.links = { rows: sorted, links };
    }
  }
}

// ---------- Кластеры, по которым статьи уже написаны и выложены
function coveredPanel() {
  const rows = S.covered || [];
  if (!rows.length) return '';
  const items = rows.map((r) => {
    const meta = [r.queries ? plural(r.queries, 'запрос', 'запроса', 'запросов') : '', r.demand ? `${n(r.demand)} в мес.` : '', r.position ? `позиция ${n(r.position)}` : ''].filter(Boolean).join(' · ');
    const article = r.live && r.url ? `<a href="${safe(r.url)}" target="_blank" rel="noopener">${safe(r.title)}</a>` : `${safe(r.title)} ${badge('Тестовая публикация', 'planned')}`;
    return `<li class="seo-covered-item"><p class="seo-strong">${safe(r.name)}</p>${meta || r.topQueries?.length ? `<p class="hint">${meta}${r.topQueries?.length ? `${meta ? ' — ' : ''}${safe(r.topQueries.join(', '))}` : ''}</p>` : ''}
      <p class="seo-covered-article">Статья: ${article}${r.publishedAt ? ` <span class="hint">· ${safe(when(r.publishedAt, { day: 'numeric', month: 'short', year: 'numeric' }))}</span>` : ''}</p></li>`;
  }).join('');
  return `<section class="panel seo-card seo-covered" aria-labelledby="seo-covered-title"><div class="seo-card-row"><h2 class="seo-card-title" id="seo-covered-title">Закрыто статьями · ${rows.length}</h2><button type="button" class="btn text small" data-action="seo-published">Все публикации ${icon('arrow')}</button></div>
    <p class="hint">Кластеры, по которым статья написана и выложена на сайт. Сервис не предлагает их повторно.</p><ul class="seo-covered-list">${items}</ul></section>`;
}

// ---------- Баланс и тарифы по API: Z.AI (квота подписки или расчётный остаток) и Топвизор
async function loadBalances(key, refresh = false) {
  try { S.balances = await api(P(`/balances${refresh ? '?refresh=1' : ''}`)); } catch (error) { S.balances = { error: error.message }; }
  if (key !== ctx.state.key) return;
  const box = ctx.workspace.querySelector('#seo-balances');
  if (box) box.outerHTML = balancesPanel();
}
// Остаток на счёте Z.AI по API: доступно, пополнено, бонусы, потрачено.
const money = (value, currency) => value === null || value === undefined ? '—' : `${currency === 'CNY' ? '¥' : '$'}${num.format(value)}`;
function accountMarkup(account) {
  if (!account) return '';
  const extra = [account.recharge !== null ? `пополнено ${money(account.recharge, account.currency)}` : '', account.gift ? `бонусы ${money(account.gift, account.currency)}` : '',
    account.spent !== null ? `потрачено ${money(account.spent, account.currency)}` : '', account.frozen ? `заморожено ${money(account.frozen, account.currency)}` : ''].filter(Boolean).join(' · ');
  return `<p class="seo-balance-sum">${money(account.balance, account.currency)}</p><p class="hint">Остаток на счёте Z.AI${extra ? ` · ${extra}` : ''}</p>`;
}
function quotaMarkup(q) {
  if (!q?.available) return '';
  const bars = q.windows.map((w) => `<li><span class="seo-quota-label">${safe(w.label)}</span><span class="seo-quota-bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${w.percent}" aria-label="${safe(w.label)}: использовано ${w.percent}%"><span style="width:${w.percent}%" class="${w.percent >= 90 ? 'bad' : w.percent >= 70 ? 'warn' : ''}"></span></span><span class="seo-quota-num">${w.percent}%${w.resetAt ? ` <span class="hint">· сброс ${safe(when(w.resetAt))}</span>` : ''}</span></li>`).join('');
  return `<p><b>${safe(q.plan)}</b> <span class="hint">· тариф Z.AI</span></p><ul class="seo-quota">${bars}</ul>`;
}
function balancesPanel() {
  const b = S.balances;
  let body;
  if (!b) body = '<p class="hint" role="status">Загружаем…</p>';
  else if (b.error) body = `<p class="error">${safe(b.error)}</p>`;
  else {
    const zai = b.zai?.account || b.zai?.available ? `${accountMarkup(b.zai.account)}${quotaMarkup(b.zai)}${b.zai.checkedAt ? `<p class="hint">По API Z.AI, ${safe(when(b.zai.checkedAt))}</p>` : ''}` : `<p>${balanceLine(b.zaiEstimate)}</p>${b.zai?.note ? `<p class="hint">${safe(human(b.zai.note))}</p>` : ''}`;
    const t = b.topvisor;
    const tv = !b.topvisorConnected ? '<p class="hint">Топвизор не подключён.</p>'
      : t?.error ? `<p class="error">${safe(human(t.error))}</p>`
      : t ? `<p>Баланс: <b>${num.format(t.balance)} ₽</b>${t.tariff ? ` · тариф ${safe(t.tariff)}` : ''}</p>${t.note ? `<p class="hint">${safe(t.note)}${t.lastOperation ? ` Последняя операция — ${safe(when(t.lastOperation, { day: 'numeric', month: 'short', year: 'numeric' }))}.` : ''}</p>` : ''}` : '';
    body = `<h3 class="seo-label">Z.AI</h3>${zai}<h3 class="seo-label">Топвизор</h3>${tv}`;
  }
  return `<section class="panel seo-card" id="seo-balances" aria-labelledby="seo-bal-title"><div class="seo-card-row"><h2 class="seo-card-title" id="seo-bal-title">Баланс и тарифы</h2><button type="button" class="btn text small" data-action="seo-balances-refresh">Обновить</button></div>${body}</section>`;
}

function analysisPanel() {
  const tabs = TABS.map(([id, label]) => `<button type="button" role="tab" id="seo-tab-${id}" aria-controls="seo-tabpanel" aria-selected="${S.tab === id}" tabindex="${S.tab === id ? 0 : -1}" data-action="seo-tab" data-id="${id}">${label}</button>`).join('');
  return `<section class="panel seo-analysis" aria-labelledby="seo-analysis-title"><div class="seo-card-head"><h2 class="section-title" id="seo-analysis-title">Анализ сайта</h2><div class="seo-tabs" role="tablist" aria-label="Разделы анализа">${tabs}</div></div>
    <div id="seo-tabpanel" role="tabpanel" aria-labelledby="seo-tab-${S.tab}">${tabContent()}</div>${notesMarkup()}</section>`;
}

function notesMarkup() {
  const notes = summary().notes || [];
  return notes.length ? `<ul class="seo-notes" aria-label="Замечания анализа">${notes.slice(0, 6).map((t) => `<li>${safe(human(t))}</li>`).join('')}</ul>` : '';
}

function tableWrap(head, rows, total, caption) {
  const more = total > ROWS_LIMIT && !S.showAll ? `<button type="button" class="btn text small" data-action="seo-show-all">Показать все ${num.format(total)} ${icon('arrow')}</button>` : '';
  return `<div class="seo-table-wrap" tabindex="0" role="region" aria-label="${safe(caption)}"><table class="seo-table"><caption class="seo-sr">${safe(caption)}</caption><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>${more ? `<div class="seo-table-more">${more}</div>` : ''}`;
}

function tabContent() {
  const data = S.tabRows[S.tab];
  if (!data) return '<p class="seo-pad hint" role="status">Загружаем…</p>';
  if (data.error) return `<div class="seo-pad">${errorMarkup(data.error, 'seo-tab-retry')}</div>`;
  const limit = (list) => (S.showAll ? list : list.slice(0, ROWS_LIMIT));
  if (S.tab === 'clusters') {
    const closed = data.rows.filter((c) => c.status === 'published').length;
    const rows = data.rows.filter((c) => c.status !== 'published').sort((x, y) => (x.status === 'rejected') - (y.status === 'rejected') || y.demand - x.demand);
    if (!rows.length) return `<p class="seo-pad hint">${closed ? 'Все кластеры закрыты статьями — они в блоке «Закрыто статьями».' : 'Кластеров пока нет.'}</p>`;
    const body = limit(rows).map((c) => {
      const [label, tone] = CLUSTER_STATUS[c.status] || [c.status || '—', 'planned'];
      const restore = c.status === 'rejected' ? ` <button type="button" class="btn text small seo-inline-btn" data-action="seo-cluster-restore" data-id="${safe(c.id)}" aria-label="Вернуть тему «${safe(c.name)}»">Вернуть</button>` : '';
      return `<tr${c.status === 'rejected' ? ' class="seo-row-muted"' : ''}><td class="seo-strong seo-wrap-cell">${safe(c.name)}</td><td>${n(c.queries.length)}</td><td>${n(c.demand)}</td><td>${pathLink(c.landingUrl)}</td><td>${c.position ? n(c.position) : dash}</td><td>${badge(label, tone)}${restore}</td></tr>`;
    }).join('');
    const need = rows.filter((c) => c.status === 'need_article').length;
    return `${tableWrap(['Кластер', 'Запросов', 'Спрос, мес.', 'Посадочная', 'Позиция', 'Статус'], body, rows.length, 'Кластеры и спрос')}
      <div class="seo-card-foot"><span>Спрос — ${srcLabel('wordstat', 'Вордстат')}, позиции — ${srcLabel('topvisor', 'Топвизор')}, посадочные — ${srcLabel('crawl', 'обход сайта')}.</span><span>${plural(rows.length, 'кластер', 'кластера', 'кластеров')}, ждут статьи — ${num.format(need)}${closed ? `, закрыто статьями — ${num.format(closed)} (блок ниже)` : ''}</span></div>`;
  }
  if (S.tab === 'backlinks') {
    const b = summary().backlinks;
    if (!b) return `<p class="seo-pad hint">${summary().sources?.webmaster === 'real' ? 'Вебмастер не отдал внешние ссылки. Запустите анализ ещё раз позже.' : 'Внешние ссылки берутся из Яндекс Вебмастера: подключите его и запустите анализ.'}</p>`;
    const rows = data.rows;
    const trend = (b.history || []).length > 1 ? `, было ${num.format(b.history[0].value)} на ${safe(when(b.history[0].date, { day: 'numeric', month: 'short' }))}` : '';
    const body = limit(rows).map((d) => `<tr><td class="seo-strong">${safe(d.domain)}</td><td>${n(d.links)}</td><td>${d.lastSeen ? safe(when(d.lastSeen, { day: 'numeric', month: 'short', year: 'numeric' })) : dash}</td><td class="seo-wrap-cell">${d.example ? `<a href="${safe(d.example)}" target="_blank" rel="noopener noreferrer">${safe(d.example.replace(/^https?:\/\//, '').slice(0, 70))}</a>` : dash}</td><td>${pathLink(d.target)}</td></tr>`).join('');
    return `<div class="seo-pad"><p><strong>${num.format(b.total)}</strong> ${plural(b.total, 'внешняя ссылка', 'внешние ссылки', 'внешних ссылок').replace(/^\S+ /, '')} на сайт${trend}. Доноров в выборке: <strong>${num.format(rows.length)}</strong>${b.sampled < b.total ? ` (по ${num.format(b.sampled)} ссылкам)` : ''}.</p></div>
      ${rows.length ? tableWrap(['Донор', 'Ссылок', 'Последний обход', 'Пример', 'Куда ведёт'], body, rows.length, 'Внешние ссылки по доменам') : ''}
      <div class="seo-card-foot"><span>Ссылочный профиль — ${srcLabel('webmaster', 'Яндекс Вебмастер')}, выборка до 500 ссылок.</span></div>`;
  }
  if (S.tab === 'positions') {
    const rows = data.rows;
    if (!rows.length) return '<p class="seo-pad hint">Позиций нет. Проверку позиций запускаете вы в Топвизоре.</p>';
    const body = limit(rows).map((q) => `<tr><td class="seo-strong seo-wrap-cell">${safe(q.q)}</td><td>${q.position ? n(q.position) : dash}</td><td>${n(q.freq)}</td><td>${pathLink(q.url)}</td><td class="seo-muted-cell">${safe(q.cluster)}</td></tr>`).join('');
    return `${tableWrap(['Запрос', 'Позиция', 'Частота', 'Страница', 'Кластер'], body, rows.length, 'Позиции запросов')}
      <div class="seo-card-foot"><span>Позиции — из последней проверки: ${srcLabel('topvisor', 'Топвизор')}. Проверку позиций запускаете вы в Топвизоре.</span></div>`;
  }
  if (S.tab === 'structure') {
    const rows = data.rows;
    if (!rows.length) return '<p class="seo-pad hint">Страницы не найдены.</p>';
    const body = limit(rows).map((p) => `<tr><td>${pathLink(p.url)}</td><td class="seo-wrap-cell">${safe(p.title || p.h1 || '')}</td><td>${safe(PAGE_KIND[p.kind] || p.kind || '')}</td><td>${n(p.depth)}</td><td>${n(p.words)}</td><td>${n(p.inlinks)}</td><td>${n(p.outlinks)}</td></tr>`).join('');
    return `${tableWrap(['Адрес', 'Заголовок', 'Тип', 'Вложенность', 'Слов', 'Ссылок на неё', 'Ссылок с неё'], body, rows.length, 'Структура сайта')}
      <div class="seo-card-foot"><span>${plural(rows.length, 'страница', 'страницы', 'страниц')} — ${srcLabel('crawl', 'обход сайта')}.</span></div>`;
  }
  const options = data.rows.slice(0, 500).map((p) => `<option value="${safe(p.url)}" ${p.url === S.linksUrl ? 'selected' : ''}>${safe(p.url.replace(/^https?:\/\/[^/]+/, '') || '/')} · ${p.inlinks || 0} вх.</option>`).join('');
  const orphans = summary().orphans ?? data.rows.filter((p) => !p.inlinks && p.kind !== 'home').length;
  const body = data.links.map((l) => `<tr><td>${pathLink(l.fromUrl)}</td><td>${pathLink(l.toUrl)}</td><td class="seo-wrap-cell">${l.anchor ? `«${safe(l.anchor)}»` : dash}</td></tr>`).join('');
  return `<div class="seo-pad seo-links-tools"><label class="field seo-links-select"><span>Страница</span><select data-seo-links>${options}</select></label><p class="hint">Страниц без входящих ссылок: <strong>${num.format(orphans)}</strong></p></div>
    ${data.links.length ? tableWrap(['Откуда', 'Куда', 'Анкор'], body, data.links.length, 'Ссылки страницы') : '<p class="seo-pad hint">У этой страницы нет внутренних ссылок.</p>'}`;
}

// ---------- публикация: включение, режим, расписание
function schedulerMarkup() {
  const sc = S.data?.scheduler;
  if (!sc) return '';
  const on = sc.enabled ?? site().enabled;
  const tone = on && !sc.reason ? 'ok' : 'warn';
  // В тексте действия дата приходит как «ГГГГ-ММ-ДД ЧЧ:ММ» — показываем её так же, как остальные даты.
  const action = sc.nextAction ? clause(sc.nextAction).replace(/\s*в (\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)/g, (_, d, t) => ` — ${when(`${d}T${t}`)}`) : '';
  return `<div class="seo-sched ${tone}" role="status">${on || !sc.reason ? `<p><strong>${on ? 'Работает' : 'Выключен'}.</strong>${action ? ` ${safe(action)}.` : ''}</p>` : action ? `<p>${safe(action)}.</p>` : ''}${sc.nextSlot ? `<p>Следующий свободный слот: ${safe(when(sc.nextSlot))}</p>` : ''}${sc.reason ? `<p>${safe(clause(sc.reason))}.</p>` : ''}</div>`;
}

function slotsHint() {
  const list = (site().nextSlots || []).slice(0, 3).map((v) => when(v)).filter(Boolean);
  return list.length ? `Ближайшие выходы: ${safe(list.join(', '))}. Время — по часовому поясу проекта.` : 'Время — по часовому поясу проекта.';
}

const perWeekWarn = (per, days) => (Number(per) > days && days > 0 ? `В выбранные дни выйдет не больше ${plural(days, 'статьи', 'статей', 'статей')} в неделю.` : '');
function updatePerWeekWarn(form) {
  const el = form.querySelector('[data-perweek-warn]');
  if (!el) return;
  const text = perWeekWarn(form.querySelector('[name="perWeek"]').value, form.querySelectorAll('[name="publishDays"]:checked').length);
  el.textContent = text;
  el.hidden = !text;
}

function publicationForm() {
  const st = site();
  const modes = [['review', 'С утверждением', 'Статья ждёт проверки и уточнений в очереди'], ['auto', 'Полностью автоматически', 'Генерация и выкладка без проверки']]
    .map(([id, title, text]) => `<label class="seo-mode"><input type="radio" name="mode" value="${id}" ${st.mode === id ? 'checked' : ''}><span><b>${title}</b><span class="hint">${text}</span></span></label>`).join('');
  const days = DAYS.map((d, i) => `<label class="pill"><input type="checkbox" name="publishDays" value="${i + 1}" ${st.publishDays.includes(i + 1) ? 'checked' : ''}>${d}</label>`).join('');
  const per = Array.from({ length: 14 }, (_, i) => `<option value="${i + 1}" ${Number(st.perWeek) === i + 1 ? 'selected' : ''}>${plural(i + 1, 'статья', 'статьи', 'статей')} в неделю</option>`).join('');
  return `<form class="panel seo-card" data-seo-form="schedule" aria-labelledby="seo-pub-title"><h2 class="seo-card-title" id="seo-pub-title">Публикация</h2>
    <label class="seo-switch"><input type="checkbox" role="switch" data-seo-enabled ${st.enabled ? 'checked' : ''}><span class="seo-switch-track" aria-hidden="true"></span><span><b>${st.enabled ? 'Автопостинг включён' : 'Автопостинг выключен'}</b><span class="hint">${st.enabled ? 'Сервис сам готовит статьи по расписанию.' : 'Сейчас статьи готовятся только по кнопке «Подобрать темы».'}</span></span></label>
    ${schedulerMarkup()}
    <fieldset class="seo-modes"><legend class="seo-sr">Режим публикации</legend>${modes}</fieldset>
    <div class="seo-schedule"><label class="field"><span>Частота</span><select name="perWeek">${per}</select></label><label class="field"><span>Время выхода</span><input type="time" name="publishTime" value="${safe(st.publishTime)}" required></label></div>
    <fieldset><legend>Дни публикации</legend><div class="pills">${days}</div></fieldset>
    <p class="seo-warn-text" data-perweek-warn ${perWeekWarn(st.perWeek, st.publishDays.length) ? '' : 'hidden'}>${safe(perWeekWarn(st.perWeek, st.publishDays.length))}</p>
    <p class="hint" data-slots>${slotsHint()}</p>
    <p class="error" role="alert" data-error hidden></p>
    <div><button type="submit" class="btn primary">Сохранить расписание</button></div></form>`;
}
function repaintPublication() {
  const form = ctx.workspace.querySelector('[data-seo-form="schedule"]');
  if (form) form.outerHTML = publicationForm();
}

async function toggleEnabled(input) {
  const want = input.checked;
  input.checked = !want; // применим только после подтверждения
  const st = site();
  if (want) {
    const t = await publishTarget();
    const first = (st.nextSlots || [])[0];
    const paid = S.data.generator === 'zai'
      ? '<li>Генерация текста и картинок платная: расходуется баланс Z.AI.</li>'
      : '<li>Ключ Z.AI не задан: работает демо-генератор, статьи шаблонные.</li>';
    const body = `<p>${st.mode === 'auto'
      ? `Сервис будет сам готовить и <strong>публиковать без проверки</strong> до ${plural(st.perWeek, 'статьи', 'статей', 'статей')} в неделю.`
      : `Сервис будет сам готовить до ${plural(st.perWeek, 'статьи', 'статей', 'статей')} в неделю и ставить их в очередь. Без вашего «Утвердить» ничего не публикуется.`}</p>
      <ul class="seo-list">${paid}${first ? `<li>Ближайший выход: ${safe(when(first))}.</li>` : ''}</ul>${targetMarkup(t)}`;
    if (!await confirmDialog({ title: 'Включить автопостинг?', body, confirm: 'Включить' })) return;
  }
  const saved = await api(P('/site'), 'PUT', { enabled: want });
  S.data.site = saved;
  await loadProject().catch(() => {});
  repaintPublication();
  ctx.workspace.querySelector('[data-seo-enabled]')?.focus();
  notify(want ? 'Автопостинг включён.' : 'Автопостинг выключен. Новые статьи сами не готовятся.');
}

function connStatus(c, srcFromAnalysis) {
  if (!c) return srcFromAnalysis === 'demo' ? ['Не подключено · демо', 'warn'] : ['Не подключено', 'off'];
  const date = c.checkedAt ? ` · проверено ${when(c.checkedAt)}` : '';
  if (c.status === 'connected') return [`Подключено${date}`, 'ok'];
  if (c.status === 'error') return [`Ошибка${date}`, 'bad'];
  return [c.note ? 'Сохранено, не проверено' : 'Не проверено', 'warn'];
}

function sourcesPanel() {
  const sources = summary().sources || {};
  const rows = SOURCE_ROWS.map(([kind, label]) => {
    if (kind === 'crawl') {
      const src = sources.crawl;
      const [text, tone] = src === 'real' ? ['Сайт обойдён', 'ok'] : src === 'demo' ? ['Демо-обход', 'warn'] : ['Ещё не обходили', 'off'];
      return `<li><span>${label}</span><span class="seo-state ${tone}">${text}</span></li>`;
    }
    const c = conn(kind);
    let [text, tone] = connStatus(c, sources[kind]);
    if (c?.status === 'connected') text = kind === 'ssh' ? `${c.settings?.username ? `${c.settings.username}@` : ''}${c.settings?.host || 'подключено'}` : 'Подключено';
    if (c?.status === 'error') text = 'Ошибка';
    const noChecks = kind === 'topvisor' && (sources.topvisor === 'empty' || (c?.note || '').includes('не было проверок'));
    if (noChecks) { text = 'Нет проверок позиций'; tone = 'warn'; }
    const extra = kind === 'topvisor' ? `<span class="seo-source-note">${noChecks ? 'В Топвизоре ещё не было проверок позиций — позиции не учитываются. Запустите проверку в Топвизоре сами.' : 'Проверку позиций запускаете вы в Топвизоре'}</span>` : '';
    const name = kind === 'ssh' ? `SSH · ${CMS[site().cms] || site().cms}` : label;
    return `<li><span>${safe(name)}${extra}</span><span class="seo-state ${tone}">${safe(text)}</span></li>`;
  }).join('');
  return `<section class="panel seo-card" aria-labelledby="seo-src-title"><div class="seo-card-row"><h2 class="seo-card-title" id="seo-src-title">Источники данных</h2><button type="button" class="btn text small" data-action="seo-settings">Настроить</button></div><ul class="seo-sources">${rows}</ul>
    <p class="hint">Генерация: ${S.data.generator === 'zai' ? 'Z.AI · GLM' : 'демо-генератор (ключ Z.AI не задан)'}</p></section>`;
}

// ================= ПОДБОР ТЕМ
async function planDialog() {
  let clusters = S.tabRows.clusters?.rows;
  if (!clusters) {
    try { clusters = (await api(P('/clusters'))).map(normCluster); S.tabRows.clusters = { rows: clusters }; } catch { clusters = []; }
  }
  const options = clusters.filter((c) => ['need_article', 'strengthen'].includes(c.status)).sort((x, y) => y.demand - x.demand).slice(0, 12);
  const list = options.length
    ? `<fieldset><legend>Кластеры для статей</legend><p class="hint">Отмечены самые востребованные. Можно выбрать до 10.</p><div class="seo-plan-list">${options.map((c, i) => `<label class="client-option"><input type="checkbox" name="clusterIds" value="${safe(c.id)}" ${i < 3 ? 'checked' : ''}><span>${safe(c.name)} <span class="hint">· ${n(c.demand)} в мес. · ${safe((CLUSTER_STATUS[c.status] || [''])[0])}</span></span></label>`).join('')}</div></fieldset>
       <label class="field seo-count-field"><span>Если ничего не отмечено — сколько статей</span><input type="number" name="count" min="1" max="10" value="3" required></label>`
    : '<p class="seo-warnbox">Свободных тем нет: все кластеры со спросом уже закрыты, в работе или отклонены. Запустите анализ заново или верните отклонённые темы во вкладке «Кластеры и спрос».</p>';
  ctx.dialog.innerHTML = `<form data-seo-form="plan"><header class="dialog-head"><h2 class="section-title" id="dialog-title">Подобрать темы</h2>${ctx.closeButton()}</header>
    <div class="dialog-body">${list}
    <p class="hint">Статьи сгенерируются в фоне и появятся в очереди на утверждение.</p><p class="error" role="alert" data-error hidden></p></div>
    <footer class="dialog-foot"><button type="button" class="btn" data-action="close">${options.length ? 'Отмена' : 'Закрыть'}</button>${options.length ? `<button type="submit" class="btn primary">${icon('spark')} Подобрать</button>` : ''}</footer></form>`;
  ctx.dialog.showModal();
}

// ================= НА УТВЕРЖДЕНИИ
function setArticleParam(id) {
  const u = new URL(location.href);
  if (u.searchParams.get('view') !== 'seo-review') return;
  if ((u.searchParams.get('article') || '') === (id || '')) return;
  if (id) u.searchParams.set('article', id); else u.searchParams.delete('article');
  history.replaceState(history.state, '', u);
}

async function loadReview(key, focus) {
  const [, list] = await Promise.all([loadProject(), api(P('/articles'))]);
  if (key !== ctx.state.key) return;
  const prevArticles = new Map(S.articles.map((a) => [a.id, a]));
  S.articles = list.map(normArticle);
  reportPublishing(prevArticles, S.articles);
  const fromUrl = new URLSearchParams(location.search).get('article');
  if (fromUrl) S.current = fromUrl;
  const queue = S.articles.filter(inQueue);
  if (!queue.find((a) => a.id === S.current)) S.current = (queue.find((a) => a.status === 'review') || queue[0])?.id || '';
  S.article = S.current ? normArticle(await api(`/seo/articles/${S.current}`)) : null;
  if (key !== ctx.state.key) return;
  setArticleParam(S.current);
  paint('seo-review', key, reviewMarkup(), focus);
  reviewPoll(key);
}

const busy = () => S.articles.some((a) => ['generating', 'publishing'].includes(a.status)) || S.watch.size > 0;
function reviewPoll(key) {
  if (!busy()) return;
  poll('seo-review', key, async () => {
    const list = (await api(P('/articles'))).map(normArticle);
    if (key !== ctx.state.key) return;
    const before = new Map(S.articles.map((a) => [a.id, a]));
    const sig = (arr) => JSON.stringify(arr.map((a) => [a.id, a.status, a.revision]));
    const changed = sig(list) !== sig(S.articles);
    S.articles = list;
    reportPublishing(before, list);
    if (changed) {
      const cur = list.find((a) => a.id === S.current);
      if (!cur || !inQueue(cur)) S.current = (list.find((a) => a.status === 'review') || list.find(inQueue))?.id || '';
      if (S.current && (S.article?.id !== S.current || S.article?.status !== cur?.status || S.article?.revision !== cur?.revision)) S.article = normArticle(await api(`/seo/articles/${S.current}`));
      if (!S.current) S.article = null;
      setArticleParam(S.current);
      refreshReviewParts();
      const p = await api(P()).catch(() => null);
      if (p) { S.data = p; updateCount(p.counts); }
    }
    reviewPoll(key);
  });
}

// Результат «Опубликовать сейчас» сообщаем сразу, а не только в «Опубликовано».
function reportPublishing(before, list) {
  for (const id of [...S.watch]) {
    const a = list.find((x) => x.id === id);
    if (!a || a.status === 'publishing' || a.status === 'approved') continue;
    S.watch.delete(id);
    if (a.status === 'published') notify(a.publishMode === 'dry-run' ? `«${a.title}»: тестовая публикация готова.` : `«${a.title}» опубликована на сайте.`);
    else if (isPubFail(a)) notify(`Не удалось опубликовать «${a.title}»: ${clause(a.error) || 'ошибка'}. Подробности — в «Опубликовано».`);
  }
}

function refreshReviewParts() {
  const root = ctx.workspace;
  const q = root.querySelector('#seo-queue');
  if (!q || !S.article) return void reload();
  const focusId = document.activeElement?.closest?.('#seo-queue') ? document.activeElement.dataset.id : '';
  q.outerHTML = queueMarkup();
  if (focusId) root.querySelector(`#seo-queue [data-id="${CSS.escape(focusId)}"]`)?.focus();
  const prev = root.querySelector('#seo-preview');
  if (prev && prev.dataset.key !== previewKey()) prev.outerHTML = previewMarkup();
  for (const [sel, fn] of [['#seo-facts', factsMarkup], ['#seo-history', historyMarkup], ['#seo-review-actions', actionsMarkup], ['#seo-mbar', mobileBar], ['#seo-review-head-actions', reviewHeadActions], ['#seo-failbar-slot', () => `<div id="seo-failbar-slot">${failedBanner()}</div>`]]) {
    const el = root.querySelector(sel);
    if (el) el.outerHTML = fn();
  }
  const refine = root.querySelector('[data-seo-form="refine"]');
  if (refine && refine.dataset.article !== S.article.id) refine.outerHTML = refineMarkup();
  const images = root.querySelector('#seo-images');
  if (images && images.dataset.key !== previewKey()) images.outerHTML = imagesMarkup();
}

const previewKey = () => `${S.article?.id}:${S.article?.status}:${S.article?.revision}:${S.article?.updatedAt}`;

function reviewHeadActions() {
  const ready = S.articles.filter((a) => a.status === 'review').length;
  return `<div class="seo-actions" id="seo-review-head-actions">${planButton()}${ready > 1 ? `<button type="button" class="btn primary" data-action="seo-approve-all">${icon('check')} Утвердить все (${ready})</button>` : ''}</div>`;
}

function reviewMarkup() {
  const queue = S.articles.filter(inQueue);
  const head = `<header class="page-head seo-head"><div><h1 tabindex="-1">На утверждении</h1><p class="lede">${queue.length ? `Проверьте, как статья будет выглядеть на ${safe(domain())}, и утвердите её или попросите доработать.` : 'Здесь появляются статьи перед выкладкой на сайт.'}</p></div>${reviewHeadActions()}</header>`;
  const approved = S.articles.filter((a) => ['approved', 'publishing'].includes(a.status));
  const waiting = approved.length ? `<section class="panel seo-waiting" aria-labelledby="seo-waiting-title"><h2 class="seo-card-title" id="seo-waiting-title">Утверждены, ждут выхода · ${approved.length}</h2><ul>${approved.map((a) => `<li><span>${safe(a.title)}</span><span class="seo-waiting-side"><span class="hint">${a.status === 'publishing' ? 'публикуется…' : a.scheduledAt ? safe(when(a.scheduledAt)) : 'в ближайший слот'}</span>${a.status === 'approved' ? `<button type="button" class="btn text small" data-action="seo-approve-now" data-id="${safe(a.id)}" aria-label="Опубликовать сейчас «${safe(a.title)}»">Опубликовать сейчас</button>` : ''}</span></li>`).join('')}</ul><button type="button" class="btn text small" data-action="seo-published">Все публикации ${icon('arrow')}</button></section>` : '';
  const fail = `<div id="seo-failbar-slot">${failedBanner()}</div>`;
  if (!queue.length) {
    const mode = site().mode === 'auto' && site().enabled ? '<p class="hint">Включён режим «Полностью автоматически»: статьи выходят без проверки.</p>' : '';
    const cta = hasAnalysis()
      ? `<button type="button" class="btn primary" data-action="seo-plan">${icon('spark')} Подобрать темы</button>`
      : '<button type="button" class="btn primary" data-action="seo-overview">Открыть обзор и запустить анализ</button>';
    const text = hasAnalysis() ? 'Сервис возьмёт кластеры со спросом и без посадочной страницы и подготовит статьи. Вы проверите их здесь.' : 'Сначала запустите анализ сайта: темы подбираются из кластеров со спросом.';
    return `${head}${demoBanner()}${fail}<div class="panel seo-empty seo-empty-big"><span class="seo-empty-icon" aria-hidden="true">${icon('check')}</span><div><h2 class="section-title">Очередь пуста</h2><p class="hint">${text}</p>${mode}</div>${cta}</div>${waiting}`;
  }
  return `<div class="seo-review-page">${head}${demoBanner()}${fail}<div class="seo-review">${queueMarkup()}${S.article ? previewMarkup() : '<section class="panel seo-preview" id="seo-preview"></section>'}<div class="seo-aside" aria-label="Что заложено и действия">${S.article ? actionsMarkup() + factsMarkup() + refineMarkup() + imagesMarkup() + historyMarkup() : ''}</div></div>${waiting}${S.article ? mobileBar() : ''}</div>`;
}

function queueMarkup() {
  const queue = S.articles.filter(inQueue);
  const items = queue.map((a) => {
    const meta = [];
    if (a.scheduledAt) meta.push(safe(when(a.scheduledAt)));
    if (a.status === 'generating') meta.push('<span class="seo-gen">генерируется…</span>');
    if (isGenFail(a)) meta.push('<span class="seo-bad-text">ошибка генерации</span>');
    if (a.generator === 'demo') meta.push('демо-текст');
    return `<li><button type="button" class="seo-queue-item" data-action="seo-pick" data-id="${safe(a.id)}" aria-current="${a.id === S.current}"><span class="seo-queue-title">${safe(a.title || 'Новая статья')}</span><span class="seo-queue-meta">${meta.join(' · ')}</span></button></li>`;
  }).join('');
  return `<section class="seo-queue" id="seo-queue" aria-labelledby="seo-queue-title"><h2 class="seo-queue-head" id="seo-queue-title">Очередь · ${plural(queue.length, 'статья', 'статьи', 'статей')}</h2><ul>${items}</ul></section>`;
}

function previewMarkup() {
  const a = S.article;
  const st = site();
  const path = `${st.articlesPath.replace(/\/?$/, '/')}${a.slug ? `${a.slug}/` : ''}`;
  const hero = a.images.find((i) => i.role === 'hero') || a.images.find((i) => i.role === 'cover');
  const gen = (hero?.generator || a.generator) === 'zai' ? 'сгенерировано Z.AI' : 'демо-картинка';
  const failNote = isGenFail(a) ? `<div class="seo-genfail" role="alert"><div><strong>Не удалось сгенерировать статью</strong><p>${safe(clause(a.error) || 'Генератор не ответил')}.${a.html ? ' Ниже — прошлая версия, публиковать её нельзя.' : ''}</p></div><button type="button" class="btn small primary" data-action="seo-regen" data-id="${safe(a.id)}">Повторить генерацию</button></div>` : '';
  let body;
  if (a.status === 'generating') body = '<div class="seo-generating" role="status"><span class="seo-spinner" aria-hidden="true"></span><div><strong>Статья генерируется</strong><p class="hint">Обычно это занимает пару минут. Страница обновится сама.</p></div></div>';
  else if (!a.html && isGenFail(a)) body = '';
  else body = `<article class="seo-article"><p class="seo-article-kicker">Блог${a.clusterName ? ` · ${safe(a.clusterName)}` : ''}</p><h2 class="seo-article-title">${safe(a.title)}</h2>${a.lead ? `<p class="seo-article-lead">${safe(a.lead)}</p>` : ''}<div class="seo-article-body">${articleHtml(a.html)}</div></article>`;
  const heroBlock = hero
    ? `<figure class="seo-hero"><img src="${safe(imageUrl(hero))}" alt="Главный экран статьи «${safe(a.title)}»"><figcaption><span>Главный экран · ${gen}${a.imagesStale ? ' · <span class="seo-bad-text">на картинке старый заголовок</span>' : ''}</span>${regenRole(a, 'hero')}</figcaption></figure>`
    : a.status === 'generating' || isGenFail(a) ? '' : '<div class="seo-hero seo-hero-empty"><span>Картинки ещё нет</span></div>';
  const tpl = (a.previewUrl ? `<a class="seo-browser-link" href="${safe(a.previewUrl)}" target="_blank" rel="noopener">В шаблоне сервиса</a>` : '')
    + (a.html ? `<a class="seo-browser-link" href="/api/seo/articles/${safe(a.id)}/site-preview" target="_blank" rel="noopener" title="Страница статьи вашего сайта со стилями сайта, в ней — этот текст">В дизайне сайта</a>` : '');
  return `<section class="panel seo-preview" id="seo-preview" data-key="${safe(previewKey())}" aria-labelledby="seo-preview-label">
    <div class="seo-browser"><span class="seo-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="seo-address" title="${safe(domain() + path)}">${safe(domain())}${safe(path)}</span><span class="seo-browser-note" id="seo-preview-label">Так статья будет выглядеть на сайте</span>${tpl}</div>
    ${failNote}${heroBlock}${body}</section>`;
}

function factsMarkup() {
  const a = S.article;
  const kw = a.keywords.map((k) => (typeof k === 'string' ? k : k.q || k.keyword || '')).filter(Boolean);
  const shown = S.kwOpen ? kw : kw.slice(0, 6);
  const chips = shown.map((k) => `<li class="seo-chip">${safe(k)}</li>`).join('') + (kw.length > shown.length ? `<li><button type="button" class="seo-chip more" data-action="seo-kw-more" aria-label="Показать ещё ${kw.length - shown.length} ключей">+${kw.length - shown.length}</button></li>` : '');
  const links = a.links.length ? `<ul class="seo-link-list">${a.links.map((l) => `<li>«${safe(l.anchor)}» <span aria-hidden="true">→</span><span class="seo-sr">ведёт на</span> ${pathLink(l.url)}</li>`).join('')}</ul>` : '<p class="hint">Ссылок нет.</p>';
  const cover = a.images.find((i) => i.role === 'cover');
  const tlen = a.metaTitle?.length || 0, dlen = a.metaDescription?.length || 0;
  const clusterCount = a.cluster?.queries?.length || kw.length;
  const stale = a.imagesStale ? `<div class="seo-warnbox"><p>Заголовок изменён, а на картинках — старый.</p><button type="button" class="btn small" data-action="seo-regen-images" data-id="${safe(a.id)}">Обновить картинки</button></div>` : '';
  return `<section class="panel seo-card" id="seo-facts" aria-labelledby="seo-facts-title"><h2 class="seo-card-title" id="seo-facts-title">Что заложено в статью</h2>
    <h3 class="seo-label">Кластер${a.clusterName ? ` «${safe(a.clusterName)}»` : ''} · ${plural(clusterCount, 'запрос', 'запроса', 'запросов')}</h3>${kw.length ? `<ul class="seo-chips">${chips}</ul>` : '<p class="hint">Ключи не указаны.</p>'}
    <h3 class="seo-label">Внутренние ссылки</h3>${links}
    <h3 class="seo-label">Мета</h3><dl class="seo-meta"><div><dt>Title <span class="${tlen > 70 ? 'seo-over' : ''}">${tlen} симв.</span></dt><dd>${safe(a.metaTitle) || '—'}</dd></div><div><dt>Description <span class="${dlen > 160 ? 'seo-over' : ''}">${dlen} симв.</span></dt><dd>${safe(a.metaDescription) || '—'}</dd></div></dl>
    ${stale}${cover ? `<h3 class="seo-label">Обложка для анонса</h3><img class="seo-cover-thumb" src="${safe(imageUrl(cover))}" alt="Обложка статьи «${safe(a.title)}»">${regenRole(a, 'cover')}` : ''}
    <p class="hint seo-version">Версия ${num.format(a.revision || 1)} · ${a.generator === 'zai' ? 'Z.AI · GLM' : 'демо-генератор'}${a.updatedAt ? ` · ${safe(when(a.updatedAt))}` : ''}</p></section>`;
}

// Без настоящих обложки и картинки главного экрана статья на сайт не уходит (тестовая публикация — можно).
function imagesProblemBox(a, published = false) {
  if (!a?.imagesProblem || a.status === 'generating') return '';
  return `<div class="seo-warnbox" role="status"><p>${safe(a.imagesProblem)}</p><div class="seo-conn-actions">
    <button type="button" class="btn small" data-action="seo-regen-images" data-id="${safe(a.id)}"${published ? ' data-published' : ''}>${icon('spark')} Перегенерировать картинки</button>${published ? '' : uploadButtons(a)}</div></div>`;
}
// Перегенерировать одну картинку (вторая остаётся).
function regenRole(a, role) {
  if (!['review', 'failed', 'approved'].includes(a.status)) return '';
  return `<button type="button" class="btn text small" data-action="seo-regen-images" data-id="${safe(a.id)}" data-role="${role}">${icon('spark')} Перегенерировать ${role === 'cover' ? 'обложку' : 'главный экран'}</button>`;
}
function uploadButtons(a) {
  return [['cover', 'Своя обложка'], ['hero', 'Свой главный экран']].map(([role, label]) => `<label class="btn small seo-upload">${icon('upload')} ${label}<input type="file" accept="image/jpeg,image/png" class="seo-sr" data-seo-upload="${role}" data-id="${safe(a.id)}"></label>`).join('');
}

// ---------- Палитра картинок: до 5 цветов + акцент (свотч + hex + пипетка)
const HEX = /^#[0-9a-f]{6}$/i;
function paletteFields(palette, disabled = false) {
  const colors = palette?.colors || [];
  const slot = (name, value, label, i) => `<div class="seo-swatch"><input type="color" data-swatch aria-label="${label}: выбрать цвет" value="${safe(HEX.test(value || '') ? value : '#ffffff')}" ${disabled ? 'disabled' : ''}>
    <input name="${name}" data-hex value="${safe(value || '')}" placeholder="#rrggbb" maxlength="7" pattern="#[0-9a-fA-F]{6}" aria-label="${label}: hex" autocomplete="off" spellcheck="false" ${disabled ? 'disabled' : ''}>
    ${'EyeDropper' in window ? `<button type="button" class="icon-button" data-action="seo-eyedrop" data-id="${i}" title="Пипетка" aria-label="${label}: пипетка" ${disabled ? 'disabled' : ''}>${icon('drop')}</button>` : ''}</div>`;
  return `<div class="seo-palette">${[0, 1, 2, 3, 4].map((i) => slot('color', colors[i], `Цвет ${i + 1}`, i)).join('')}</div>
    <div class="seo-palette seo-palette-accent"><span class="seo-label">Акцент</span>${slot('accent', palette?.accent, 'Акцент', 5)}</div>`;
}
function paletteValue(form) {
  const colors = [...form.querySelectorAll('input[name="color"]')].map((input) => input.value.trim()).filter(Boolean);
  if (!colors.length) return null;
  const accent = form.querySelector('input[name="accent"]')?.value.trim() || '';
  if ([...colors, accent].filter(Boolean).some((value) => !HEX.test(value))) throw new Error('Цвета — в формате #rrggbb, например #5c38b0.');
  return { colors, ...(accent ? { accent } : {}) };
}
function paletteForm() {
  const st = site();
  return `<form class="panel seo-card seo-gap" data-seo-form="palette" aria-labelledby="seo-palette-title"><h2 class="seo-card-title" id="seo-palette-title">Цвета картинок</h2>
    <p class="hint">Палитра проекта — по умолчанию для всех статей: уходит в промпт генерации картинок и в обложки-заглушки. Для отдельной статьи её можно переопределить на странице статьи.</p>
    ${paletteFields(st.palette)}
    ${st.paletteIsDefault === false ? '' : '<p class="hint">Сейчас — палитра по умолчанию.</p>'}
    <p class="error" role="alert" data-error hidden></p>
    <div class="seo-conn-actions"><button type="submit" class="btn primary small">Сохранить палитру</button>${st.paletteIsDefault === false ? '<button type="button" class="btn text small" data-action="seo-palette-reset">Вернуть по умолчанию</button>' : ''}</div></form>`;
}

// ---------- Картинки статьи: палитра статьи, «добавить / убрать / изменить», итоговые промпты
function imagesMarkup(published = false) {
  const a = S.article;
  if (!a || !['review', 'failed', 'approved', ...(published ? ['published'] : [])].includes(a.status)) return '<div id="seo-images"></div>';
  const spec = a.imageSpec || { add: [], remove: [], change: [] };
  const list = (title, items) => items.length ? `<p class="hint"><b>${title}:</b> ${items.map((item) => safe(item)).join('; ')}</p>` : '';
  const own = Boolean(a.paletteOverride);
  return `<form class="${published ? 'seo-images-dialog' : 'panel seo-card'}" id="seo-images" data-seo-form="images" data-key="${safe(previewKey())}" aria-labelledby="seo-images-title"><h2 class="seo-card-title" id="seo-images-title">Картинки</h2>
    <p class="hint">Текст статьи не меняется. Пожелания копятся: убранное не вернётся в следующих генерациях.${published ? ' Новые картинки сначала сохранятся в кабинете — на сайт их отправит кнопка «Догрузить картинки на сайт».' : ''}</p>
    <div class="seo-conn-actions">${uploadButtons(a)}<span class="hint">JPEG или PNG, от 600×300, до 10 МБ.</span></div>
    ${list('Уже добавлено', spec.add)}${list('Убрано', spec.remove)}${list('Изменения', spec.change)}
    <label class="field"><span>Добавить на картинку</span><textarea name="add" rows="2" maxlength="1000" placeholder="По пункту в строке: септик в разрезе"></textarea></label>
    <label class="field"><span>Убрать с картинки</span><textarea name="remove" rows="2" maxlength="1000" placeholder="люди, машины"></textarea></label>
    <label class="field"><span>Изменить</span><textarea name="change" rows="2" maxlength="1000" placeholder="ракурс сверху, светлее фон"></textarea></label>
    <label class="seo-check"><input type="checkbox" name="ownPalette" data-own-palette ${own ? 'checked' : ''}> Своя палитра для этой статьи</label>
    <div data-own-palette-box ${own ? '' : 'hidden'}>${paletteFields(a.paletteOverride || a.palette)}</div>
    <details class="howto"><summary>Итоговый промпт (можно править перед генерацией)</summary><div class="howto-body">
      <label class="field"><span>Обложка</span><textarea name="promptCover" rows="8" class="seo-code" maxlength="4000">${safe(a.imagePrompts?.cover || '')}</textarea></label>
      <label class="field"><span>Первый экран (hero)</span><textarea name="promptHero" rows="8" class="seo-code" maxlength="4000">${safe(a.imagePrompts?.hero || '')}</textarea></label>
      <p class="hint">Ручная правка промпта действует на одну генерацию. Пункты выше добавляются к промпту автоматически.</p></div></details>
    <p class="error" role="alert" data-error hidden></p>
    <fieldset class="seo-radios"><legend>Что перегенерировать</legend><div class="pills"><label class="pill"><input type="radio" name="roles" value="both" checked>Обе</label><label class="pill"><input type="radio" name="roles" value="cover">Только обложку</label><label class="pill"><input type="radio" name="roles" value="hero">Только главный экран</label></div></fieldset>
    <button type="submit" class="btn seo-outline" ${a.status === 'generating' ? 'disabled' : ''}>${icon('spark')} Перегенерировать</button></form>`;
}

function historyMarkup() {
  const a = S.article;
  const entries = (a.history || []).filter((h) => h.target); // запись revision 0 — служебная (тема поставлена в план)
  const items = [...entries].reverse().slice(0, 8).map((h, i, arr) => {
    const notes = (h.notes || []).filter(Boolean);
    const first = i === arr.length - 1 && entries.length === arr.length && !notes.length && h.target !== 'manual';
    const label = first ? 'первая версия' : TARGET_LABEL[h.target] || 'новая версия';
    const prompts = h.imagePrompts ? `<details class="seo-hist-prompts"><summary>Промпты картинок</summary>${Object.entries(h.imagePrompts).map(([role, text]) => `<p class="seo-label">${role === 'hero' ? 'Первый экран' : 'Обложка'}</p><pre class="seo-code">${safe(text)}</pre>`).join('')}</details>` : '';
    return `<li><p class="seo-hist-head"><strong>v${num.format(h.revision || 1)}</strong> · ${safe(label)}${h.at ? ` · <span class="hint">${safe(when(h.at))}</span>` : ''}</p>${notes.length ? `<ul class="seo-hist-notes">${notes.map((t) => `<li>«${safe(t)}»</li>`).join('')}</ul>` : h.target === 'manual' && h.title ? `<p class="hint">Заголовок: ${safe(h.title)}</p>` : ''}${prompts}</li>`;
  }).join('');
  const pending = (a.refinements || []).filter((r) => !(a.history || []).some((h) => (h.notes || []).includes(r.note))).slice(0, 3);
  const wait = pending.length ? `<p class="hint">Ждут применения: ${pending.map((r) => `«${safe(r.note)}»`).join(', ')}</p>` : '';
  return `<section class="panel seo-card" id="seo-history" aria-labelledby="seo-history-title"><h2 class="seo-card-title" id="seo-history-title">История уточнений</h2>${items ? `<ol class="seo-hist">${items}</ol>` : '<p class="hint">Уточнений ещё не было.</p>'}${wait}</section>`;
}

function refineMarkup() {
  const queueCount = S.articles.filter((a) => a.status === 'review').length;
  const scopes = [['one', 'Только эта статья'], ['all', 'Все статьи очереди']]
    .map(([id, label]) => `<button type="button" class="seo-seg" data-action="seo-scope" data-id="${id}" aria-pressed="${S.scope === id}">${label}</button>`).join('');
  const targets = TARGETS.map(([id, label]) => `<button type="button" class="seo-target" data-action="seo-target" data-id="${id}" aria-pressed="${S.target === id}">${label}</button>`).join('');
  const busyNow = S.article?.status === 'generating';
  const demo = S.article?.generator === 'demo' || S.data?.generator !== 'zai';
  return `<form class="panel seo-card seo-refine" data-seo-form="refine" data-article="${safe(S.article?.id)}" aria-labelledby="seo-refine-title"><h2 class="seo-card-title" id="seo-refine-title">Уточнение</h2>
    <div class="seo-segmented" role="group" aria-label="Для каких статей">${scopes}</div>
    <div class="seo-scope-all" data-scope-all ${S.scope === 'all' ? '' : 'hidden'}><p class="hint">Применится к ${plural(queueCount, 'статье', 'статьям', 'статьям')} в очереди. Новые статьи его не получат, если не отметить ниже.</p>
      <label class="seo-check"><input type="checkbox" name="remember"> Учитывать и в будущих статьях</label></div>
    <div class="seo-targets" role="group" aria-label="Что перегенерировать">${targets}</div>
    <label class="field"><span>Что поправить</span><textarea name="note" rows="3" maxlength="2000" required placeholder="Например: добавь блок про частые ошибки, на обложке — схема работ">${safe(S.note)}</textarea></label>
    ${demo ? '<p class="hint seo-demo-hint">Демо-генератор учитывает уточнение частично (без ключа Z.AI).</p>' : ''}
    <p class="error" role="alert" data-error hidden></p>
    <button type="submit" class="btn seo-outline" ${busyNow && S.scope === 'one' ? 'disabled' : ''}>${icon('spark')} Перегенерировать</button></form>`;
}

function actionsMarkup() {
  const a = S.article;
  if (isGenFail(a)) {
    return `<section class="panel seo-card seo-decide" id="seo-review-actions" aria-label="Решение по статье">
      <button type="button" class="btn primary seo-wide" data-action="seo-regen" data-id="${safe(a.id)}">${icon('spark')} Повторить генерацию</button>
      <p class="hint">Статья с ошибкой генерации не публикуется.</p>
      <div class="seo-decide-row"><button type="button" class="btn small seo-danger" data-action="seo-reject" data-id="${safe(a.id)}">Отклонить</button><button type="button" class="btn text small seo-danger-text" data-action="seo-delete" data-id="${safe(a.id)}">Удалить</button></div></section>`;
  }
  const locked = a.status !== 'review';
  const slot = a.scheduledAt ? `Выйдет ${safe(when(a.scheduledAt))}` : 'Выйдет в ближайший свободный слот';
  return `<section class="panel seo-card seo-decide" id="seo-review-actions" aria-label="Решение по статье">
    <button type="button" class="btn primary seo-wide" data-action="seo-approve" data-id="${safe(a.id)}" ${locked ? 'disabled' : ''}>${icon('check')} Утвердить</button>
    <p class="hint">${slot}</p>
    ${imagesProblemBox(a)}
    <div class="seo-decide-row"><button type="button" class="btn small" data-action="seo-approve-now" data-id="${safe(a.id)}" ${locked ? 'disabled' : ''}>Опубликовать сейчас</button><button type="button" class="btn small" data-action="seo-edit" data-id="${safe(a.id)}" ${locked ? 'disabled' : ''}>${icon('pencil')} Править вручную</button><button type="button" class="btn small seo-danger" data-action="seo-reject" data-id="${safe(a.id)}" ${a.status === 'generating' ? 'disabled' : ''}>Отклонить</button><button type="button" class="btn text small seo-danger-text" data-action="seo-delete" data-id="${safe(a.id)}" ${a.status === 'generating' ? 'disabled' : ''}>Удалить</button></div>${tokensMarkup(a)}</section>`;
}

// Нижняя панель на узких экранах: решение доступно без прокрутки статьи.
function mobileBar() {
  const a = S.article;
  if (!a) return '<div id="seo-mbar" hidden></div>';
  const main = isGenFail(a)
    ? `<button type="button" class="btn primary" data-action="seo-regen" data-id="${safe(a.id)}">Повторить генерацию</button>`
    : `<button type="button" class="btn primary" data-action="seo-approve" data-id="${safe(a.id)}" ${a.status !== 'review' ? 'disabled' : ''}>${icon('check')} Утвердить</button>`;
  return `<div class="seo-mbar" id="seo-mbar" role="toolbar" aria-label="Действия со статьёй">${main}<button type="button" class="btn" data-action="seo-focus-refine">Уточнить</button><button type="button" class="btn" data-action="seo-more" data-id="${safe(a.id)}" aria-haspopup="dialog">Ещё</button></div>`;
}

function moreSheet() {
  const a = S.article;
  const locked = a.status !== 'review';
  ctx.dialog.innerHTML = `<div class="seo-sheet dialog-wrap"><header class="dialog-head"><h2 class="section-title" id="dialog-title">Действия со статьёй</h2>${ctx.closeButton()}</header>
    <div class="dialog-body seo-sheet-body">
      ${isGenFail(a) ? '' : `<button type="button" class="btn" data-action="seo-approve-now" data-id="${safe(a.id)}" data-sheet ${locked ? 'disabled' : ''}>Опубликовать сейчас</button>
      <button type="button" class="btn" data-action="seo-edit" data-id="${safe(a.id)}" data-sheet ${locked ? 'disabled' : ''}>${icon('pencil')} Править вручную</button>`}
      <button type="button" class="btn seo-danger" data-action="seo-reject" data-id="${safe(a.id)}" data-sheet ${a.status === 'generating' ? 'disabled' : ''}>Отклонить</button>
      <button type="button" class="btn seo-danger" data-action="seo-delete" data-id="${safe(a.id)}" data-sheet ${a.status === 'generating' ? 'disabled' : ''}>Удалить</button>
    </div></div>`;
  ctx.dialog.showModal();
  ctx.dialog.querySelector('.seo-sheet-body button:not([disabled])')?.focus();
}

function editDialog() {
  const a = S.article;
  ctx.dialog.innerHTML = `<form data-seo-form="edit" data-id="${safe(a.id)}"><header class="dialog-head"><h2 class="section-title" id="dialog-title">Правка статьи</h2>${ctx.closeButton()}</header>
    <div class="dialog-body"><label class="field"><span>Заголовок</span><input name="title" maxlength="200" required value="${safe(a.title)}"></label>
    <label class="field"><span>Meta title</span><input name="metaTitle" maxlength="120" value="${safe(a.metaTitle)}"></label>
    <label class="field"><span>Meta description</span><textarea name="metaDescription" rows="2" maxlength="300">${safe(a.metaDescription)}</textarea></label>
    <label class="field"><span>Текст статьи, HTML</span><textarea name="html" rows="14" class="seo-code" spellcheck="false">${safe(a.html || '')}</textarea></label>
    <p class="hint">Разрешены абзацы, подзаголовки h2–h3, списки, таблицы, цитаты и ссылки на страницы сайта. Остальное сервер уберёт.</p>
    <p class="error" role="alert" data-error hidden></p></div>
    <footer class="dialog-foot"><button type="button" class="btn" data-action="close">Отмена</button><button type="submit" class="btn primary">Сохранить</button></footer></form>`;
  ctx.dialog.showModal();
}

// Картинки опубликованной статьи: текущие, своя загрузка, перегенерация с пожеланиями, догрузка на сайт.
function pubImagesDialog() {
  const a = S.article;
  const thumbs = ['cover', 'hero'].map((role) => {
    const img = a.images.find((i) => i.role === role);
    const name = role === 'cover' ? 'Обложка' : 'Главный экран';
    return `<figure class="seo-pub-image">${img ? `<img src="${safe(imageUrl(img))}" alt="${name} статьи «${safe(a.title)}»">` : '<div class="seo-hero-empty"><span>Нет</span></div>'}<figcaption>${name}${img ? ` · ${img.generator === 'zai' ? 'Z.AI' : img.generator === 'upload' ? 'загружена' : 'заглушка'}` : ''}</figcaption>
      <button type="button" class="btn small" data-action="seo-regen-images" data-id="${safe(a.id)}" data-role="${role}" data-published>${icon('spark')} Перегенерировать ${role === 'cover' ? 'обложку' : 'главный экран'}</button></figure>`;
  }).join('');
  const live = a.publishMode !== 'dry-run' && a.remoteId;
  ctx.dialog.innerHTML = `<div class="seo-pubimg dialog-wrap"><header class="dialog-head"><h2 class="section-title" id="dialog-title">Картинки: ${safe(a.title)}</h2>${ctx.closeButton()}</header>
    <div class="dialog-body"><div class="seo-pub-images">${thumbs}</div>
    ${a.imagesPending && live ? `<div class="seo-warnbox"><p>Новые картинки сохранены в кабинете, на сайте пока старые.</p><button type="button" class="btn small primary" data-action="seo-push-images" data-id="${safe(a.id)}" data-sheet>${icon('upload')} Догрузить картинки на сайт</button></div>` : ''}
    ${imagesProblemBox(a, true)}${imagesMarkup(true)}</div></div>`;
  if (!ctx.dialog.open) ctx.dialog.showModal();
}
async function deleteArticle(id) {
  const a = S.articles.find((x) => x.id === id) || (S.article?.id === id ? S.article : null) || normArticle(await api(`/seo/articles/${id}`));
  const live = (a.status === 'published' || isPubFail(a)) && a.publishMode !== 'dry-run' && a.remoteId;
  const where = { 'wp-posts': 'Запись уйдёт в корзину WordPress — её можно восстановить из админки.', 'wp-cpt-existing': 'Запись уйдёт в корзину WordPress — её можно восстановить из админки.', 'wp-plugin': 'Запись уйдёт в корзину WordPress — её можно восстановить из админки.',
    'modx-parent': 'Ресурс MODX уйдёт в корзину (снимается с публикации).', 'static-dir': 'Страница статьи удалится с сервера, адрес — из sitemap.xml и списка статей.', hook: 'Приёмник удалит статью (действие delete).' }[a.targetType] || 'Статья удалится с сайта.';
  const values = await confirmDialog({
    title: 'Удалить статью?', danger: true, confirm: 'Удалить',
    body: `<p>«${safe(a.title)}» удалится из сервиса вместе с картинками и историей. Тема снова станет доступна для новой статьи.</p>
      ${live ? `<label class="seo-check"><input type="checkbox" name="fromSite" checked> Удалить и с сайта</label><p class="hint">${safe(where)} Чужие записи сервис не трогает.</p>` : a.publishMode === 'dry-run' ? '<p class="hint">Это тестовая публикация — на сайте статьи нет.</p>' : ''}`,
  });
  if (!values) return false;
  const res = await api(`/seo/articles/${id}`, 'DELETE', { fromSite: values.get('fromSite') === 'on' });
  notify(res.site === 'removed' ? 'Статья удалена из сервиса и с сайта.' : res.site === 'missing' ? 'Статья удалена из сервиса. На сайте её уже не было.' : res.site === 'kept' ? 'Статья удалена из сервиса, на сайте она осталась.' : 'Статья удалена.');
  if (S.current === id) { S.current = ''; S.article = null; setArticleParam(''); }
  delete S.tabRows.clusters; delete S.tabRows.positions;
  return true;
}

// ================= ОПУБЛИКОВАНО
async function loadPublished(key, focus) {
  const [, list, sync] = await Promise.all([loadProject(), api(P('/articles')), api(P('/sync')).catch(() => null)]);
  if (key !== ctx.state.key) return;
  const before = new Map(S.articles.map((a) => [a.id, a]));
  const wasSyncing = S.sync?.running;
  S.articles = list.map(normArticle);
  S.sync = sync;
  reportPublishing(before, S.articles);
  if (wasSyncing && sync && !sync.running) notify(sync.error ? `Сверка: ${human(sync.error)}` : sync.missing ? `Сверка готова: не на сайте — ${sync.missing}.` : 'Сверка готова: все статьи на сайте.');
  paint('seo-published', key, publishedMarkup(), focus);
  if (sync?.running) poll('seo-published', key, () => loadPublished(key), 2000);
  else if (S.articles.some((a) => a.status === 'publishing' || a.imagesPushing || a.imageRegen)) poll('seo-published', key, () => loadPublished(key), 4000);
}

function publishedMarkup() {
  const items = S.articles.filter((a) => a.status === 'published' || a.status === 'publishing' || a.imageRegen || isPubFail(a))
    .sort((x, y) => (Boolean(y.siteMissing) - Boolean(x.siteMissing)) || (isPubFail(y) - isPubFail(x)) || String(y.publishedAt || y.updatedAt || '').localeCompare(String(x.publishedAt || x.updatedAt || '')));
  const sync = S.sync || {};
  const syncBtn = `<button type="button" class="btn" data-action="seo-sync" ${sync.running ? 'disabled aria-busy="true"' : ''}>${icon('refresh')} ${sync.running ? 'Сверяем…' : 'Сверить с сайтом'}</button>`;
  const head = `<header class="page-head seo-head"><div><h1 tabindex="-1">Опубликовано</h1><p class="lede">Статьи, которые сервис выложил на ${safe(domain() || 'сайт')}, и неудачные попытки.</p></div><div class="seo-actions">${syncBtn}</div></header>`;
  const lost = S.articles.filter((a) => a.siteMissing && (a.status === 'published' || isPubFail(a)));
  const syncLine = sync.finishedAt && !sync.running
    ? `<p class="${lost.length || sync.error ? 'seo-warnbox' : 'notice'} seo-gap" role="status">Сверка ${safe(when(sync.finishedAt))}: ${sync.error ? safe(human(sync.error)) + ' ' : ''}${lost.length ? `<b>${plural(lost.length, 'статьи', 'статей', 'статей')} нет на сайте</b> — они выделены красным. Опубликуйте, поправьте или удалите их из сервиса (тема вернётся в анализ).` : 'все проверенные статьи есть на сайте.'}${sync.unchecked ? ` Не проверено: ${sync.unchecked}.` : ''}</p>`
    : sync.running ? '<p class="notice seo-gap" role="status">Сверяем статьи с сайтом…</p>' : '';
  if (!items.length) return `${head}${syncLine}<div class="panel seo-empty seo-empty-big"><span class="seo-empty-icon" aria-hidden="true">${icon('sheet')}</span><div><h2 class="section-title">Публикаций пока нет</h2><p class="hint">Утвердите статью в очереди — после выхода она появится здесь.</p></div><button type="button" class="btn primary" data-action="seo-review">Открыть очередь</button></div>`;
  const dry = items.some((a) => a.publishMode === 'dry-run');
  const rows = items.map((a) => {
    let state = '';
    let link = '';
    if (a.status === 'published' && a.publishMode === 'dry-run') {
      state = badge('Тестовая публикация', 'planned');
      link = a.previewUrl ? `<a href="${safe(a.previewUrl)}" target="_blank" rel="noopener">Открыть тестовую страницу</a>` : '';
      if (a.url || a.publishedUrl) link += `<span class="hint">на сайте будет: ${safe(String(a.url || a.publishedUrl).replace(/^https?:\/\//, ''))}</span>`;
      if (a.publishNote) link += `<span class="hint">${safe(human(a.publishNote))}</span>`;
    } else if (a.status === 'published') {
      state = badge('На сайте', 'covered');
      const url = a.publishedUrl || a.url;
      link = url ? `<a href="${safe(url)}" target="_blank" rel="noopener" class="seo-url">${safe(url.replace(/^https?:\/\//, ''))}</a>` : '';
    }
    if (a.status === 'publishing') state = badge('Публикуется…', 'strengthen');
    if (isPubFail(a)) state = badge('Ошибка публикации', 'failed');
    if (a.siteChanged) state = badge('Изменена на сайте', 'need');
    if (a.imageRegen) state = badge('Картинки генерируются…', 'strengthen');
    else if (a.imagesPushing) state = badge('Картинки отправляются…', 'strengthen');
    else if (a.imagesPending && a.status === 'published') state += badge('Новые картинки не на сайте', 'need');
    const date = a.publishedAt ? `<time datetime="${safe(a.publishedAt)}">${safe(when(a.publishedAt, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</time>` : '';
    const missing = a.status === 'published' && a.siteFound === false
      ? `<p class="seo-warnbox">Не найдена на сайте: адрес ответил ${a.siteHttp ? `HTTP ${safe(a.siteHttp)}` : 'ошибкой соединения'}. Проверьте, что запись опубликована и адрес открывается, затем нажмите «Сверить снова».</p>` : '';
    const gone = a.siteExists === false ? '<p class="hint">Записи на сайте нет — её удалили. При повторной публикации она создастся заново.</p>' : '';
    const changed = a.siteChanged ? `<p class="seo-warnbox">Текст правили на сайте после публикации${a.siteCheckedAt ? ` (сверено ${safe(when(a.siteCheckedAt))})` : ''}. Сервис не перезапишет запись без вашего решения.</p>` : '';
    const error = (isPubFail(a) && !a.siteChanged ? `<p class="error">${safe(human(a.error) || 'Не удалось выложить статью.')}</p>` : changed)
      + (a.status === 'published' && a.error ? `<p class="seo-warnbox">${safe(human(a.error))}</p>` : '');
    const label = `«${safe(a.title)}»`;
    let retry = isPubFail(a) && !a.siteChanged ? `<button type="button" class="btn small" data-action="seo-retry" data-id="${safe(a.id)}" aria-label="Повторить публикацию ${label}">Повторить публикацию</button>` : '';
    if (isPubFail(a) && a.errorCode === 'slug_taken') retry = `<button type="button" class="btn small" data-action="seo-new-slug" data-id="${safe(a.id)}" aria-label="Опубликовать с другим адресом ${label}">Опубликовать с другим адресом</button>`;
    if (a.status === 'published' && a.siteFound === false && !a.siteChanged) retry = `<button type="button" class="btn small" data-action="seo-check-site" data-id="${safe(a.id)}" aria-label="Сверить снова ${label}">Сверить снова</button>`;
    if (a.siteChanged) retry = `<button type="button" class="btn small" data-action="seo-check-site" data-id="${safe(a.id)}" aria-label="Сверить с сайтом ${label}">Сверить снова</button><button type="button" class="btn small seo-danger" data-action="seo-overwrite" data-id="${safe(a.id)}" aria-label="Перезаписать версией сервиса ${label}">Перезаписать</button>`;
    else if (a.status === 'published' && a.publishMode !== 'dry-run' && a.remoteId) retry = `<button type="button" class="btn text small" data-action="seo-check-site" data-id="${safe(a.id)}" aria-label="Сверить с сайтом ${label}">Сверить с сайтом</button><button type="button" class="btn small" data-action="seo-republish" data-id="${safe(a.id)}" aria-label="Обновить на сайте ${label}">Обновить на сайте</button>`;
    // Тестовая публикация, а цель уже настроена — можно отправить на сайт.
    else if (a.status === 'published' && a.publishMode === 'dry-run' && S.data?.site?.target?.type) retry = `<button type="button" class="btn small" data-action="seo-republish" data-id="${safe(a.id)}" aria-label="Отправить на сайт ${label}">Отправить на сайт</button>`;
    const liveNow = a.status === 'published' && a.publishMode !== 'dry-run' && a.remoteId;
    if (a.imageRegen || a.imagesPushing) retry = '';
    if (liveNow && a.imagesPending && !a.imagesPushing && !a.imageRegen) retry = `<button type="button" class="btn small primary" data-action="seo-push-images" data-id="${safe(a.id)}" aria-label="Догрузить картинки на сайт ${label}">${icon('upload')} Догрузить картинки на сайт</button>${retry}`;
    if (a.status === 'published' || a.siteChanged) retry += `<button type="button" class="btn text small" data-action="seo-pub-edit" data-id="${safe(a.id)}" aria-label="Править ${label}">${icon('pencil')} Править</button>`;
    if (a.status === 'published' && !a.imagesPushing) retry += `<button type="button" class="btn text small" data-action="seo-pub-images" data-id="${safe(a.id)}" aria-label="Картинки ${label}">${icon('spark')} Картинки</button>`;
    if (!a.imageRegen && !a.imagesPushing && a.status !== 'publishing') retry += `<button type="button" class="btn text small seo-danger-text" data-action="seo-delete" data-id="${safe(a.id)}" aria-label="Удалить ${label}">Удалить</button>`;
    const lostHere = a.siteMissing && (a.status === 'published' || isPubFail(a)) && !a.imageRegen && !a.imagesPushing;
    if (lostHere) {
      state = badge('Нет на сайте', 'failed');
      retry = `<button type="button" class="btn small primary" data-action="seo-republish" data-id="${safe(a.id)}" aria-label="Опубликовать ${label}">Опубликовать</button>`
        + `<button type="button" class="btn small" data-action="seo-pub-edit" data-id="${safe(a.id)}" aria-label="Редактировать ${label}">${icon('pencil')} Редактировать</button>`
        + `<button type="button" class="btn small seo-danger" data-action="seo-forget" data-id="${safe(a.id)}" aria-label="Удалить из сервиса ${label}">Удалить из сервиса</button>`
        + `<button type="button" class="btn text small" data-action="seo-pub-images" data-id="${safe(a.id)}" aria-label="Картинки ${label}">${icon('spark')} Картинки</button>`;
    }
    const cover = a.images.find((i) => i.role === 'cover');
    return `<li class="seo-pub${isPubFail(a) && !a.siteChanged ? ' failed' : ''}${a.siteChanged ? ' changed' : ''}${lostHere ? ' missing' : ''}">${cover ? `<img class="seo-pub-thumb" src="${safe(imageUrl(cover))}" alt="" loading="lazy">` : ''}<div class="seo-pub-main"><h2 class="seo-pub-title">${safe(a.title)}</h2><div class="seo-pub-meta">${[date, link].filter(Boolean).join('<span aria-hidden="true">·</span>')}</div>${error}${gone}${missing}</div><div class="seo-pub-side">${state}${retry}</div></li>`;
  }).join('');
  return `${head}${syncLine}${dry ? '<p class="notice seo-gap">Тестовые публикации сохранены на сервере кабинета, а не на сайте: SSH не настроен, статья сделана демо-генератором или включён тестовый режим.</p>' : ''}<ul class="panel seo-pubs">${rows}</ul>`;
}

// ================= ДОСТУПЫ И НАСТРОЙКИ
async function loadSettings(key, focus) {
  await loadProject();
  if (key !== ctx.state.key) return;
  const root = site().webRoot;
  // Корень мог появиться или смениться после первого открытия — старый путь вне корня сервер не откроет.
  if (!S.ssh.entries && !S.ssh.file || !S.ssh.path || (root && !(S.ssh.path + '/').startsWith(root.replace(/\/+$/, '') + '/'))) { S.ssh = { ...S.ssh, path: root || '/', entries: null, file: null, error: '' }; }
  paint('seo-settings', key, settingsMarkup(), focus);
  // Список файлов открываем сами только при проверенном подключении (иначе — по кнопке).
  if (root && conn('ssh')?.status === 'connected' && !S.ssh.entries && !S.ssh.file) void sshOpen(S.ssh.path);
}

function settingsMarkup() {
  const st = site();
  const d = phDomain();
  const cmsOptions = Object.entries(CMS).map(([id, label]) => `<option value="${id}" ${st.cms === id ? 'selected' : ''}>${label}</option>`).join('');
  const siteForm = `<form class="panel seo-card" data-seo-form="site" aria-labelledby="seo-site-title"><h2 class="seo-card-title" id="seo-site-title">Сайт</h2>
    <div class="seo-grid-2"><label class="field"><span>Домен</span><input name="domain" required placeholder="example.ru" value="${safe(st.domain || domain())}" autocomplete="off"></label><label class="field"><span>Раздел статей</span><input name="articlesPath" required placeholder="/blog/" value="${safe(st.articlesPath)}"></label></div>
    <div class="seo-grid-2"><label class="field"><span>CMS</span><select name="cms">${cmsOptions}</select></label><label class="field"><span>Корень сайта на сервере</span><input name="webRoot" placeholder="/var/www/${safe(d)}/public_html" value="${safe(st.webRoot)}" autocomplete="off" spellcheck="false"></label></div>
    <label class="field"><span>Постоянные требования к статьям</span><textarea name="guidelines" rows="4" maxlength="3000" placeholder="Например: обращаться на «вы», не упоминать цены, в конце — призыв оставить заявку">${safe(st.guidelines || '')}</textarea></label>
    <p class="hint">Требования учитываются во всех новых статьях. Сюда же попадают уточнения с отметкой «Учитывать и в будущих статьях».</p>
    <p class="error" role="alert" data-error hidden></p><div><button type="submit" class="btn primary">Сохранить сайт</button></div></form>`;
  const step = S.step || firstOpenStep();
  const done = stepDone();
  const idx = STEPS.findIndex(([id]) => id === step);
  const stepper = `<nav class="wizard" aria-label="Шаги подключения сайта"><ol>${STEPS.map(([id, label], i) => `<li><button type="button" class="wizard-step${done[id] ? ' done' : ''}" data-action="seo-step" data-id="${id}" ${id === step ? 'aria-current="step"' : ''}><span class="wizard-num" aria-hidden="true">${done[id] ? icon('check') : i + 1}</span><span class="wizard-label">${label}</span><span class="seo-sr">${done[id] ? ' — готово' : ''}</span></button></li>`).join('')}</ol></nav>`;
  let body = '';
  if (step === 'access') body = `<div class="seo-columns seo-settings-top">${siteForm}${connCard(KINDS.find((k) => k.kind === 'ssh'))}</div>
    <details class="howto seo-tools"${S.ssh.entries || S.ssh.file || S.ssh.output ? ' open' : ''}><summary>Инструменты SSH: файлы сайта и команды</summary><div class="howto-body"><h2 class="section-title seo-section seo-sr">Инструменты SSH</h2>${sshTools()}</div></details>`;
  if (step === 'target') body = targetPanel();
  if (step === 'sources') body = `<p class="lede seo-gap">Источники нужны для анализа спроса и позиций. Все необязательны: без них цифры будут примерными.</p><div class="seo-conn-grid">${KINDS.filter((k) => k.kind !== 'ssh').map(connCard).join('')}</div>`;
  if (step === 'mode') body = `<div class="seo-mode-step">${publicationForm()}${paletteForm()}</div>`;
  const nav = `<div class="wizard-foot">${idx > 0 ? `<button type="button" class="btn" data-action="seo-step" data-id="${STEPS[idx - 1][0]}">${icon('back')} ${STEPS[idx - 1][1]}</button>` : '<span></span>'}${idx < STEPS.length - 1 ? `<button type="button" class="btn primary" data-action="seo-step" data-id="${STEPS[idx + 1][0]}">Далее: ${STEPS[idx + 1][1]} ${icon('arrow')}</button>` : ''}</div>`;
  return `<header class="page-head"><div><h1 tabindex="-1">Доступы и настройки</h1><p class="lede">Четыре шага подключения сайта. Секреты хранятся зашифрованными и в кабинет обратно не выводятся.</p></div></header>${demoBanner()}
    ${stepper}<section class="wizard-body" aria-label="${safe(STEPS[idx][1])}">${body}</section>${nav}`;
}

function stepDone() {
  const st = site();
  return {
    access: Boolean(st.domain && conn('ssh')?.status === 'connected'),
    target: Boolean(st.target?.configured),
    sources: ['metrika', 'gsc', 'webmaster', 'topvisor'].some((k) => conn(k)?.status === 'connected'),
    mode: Boolean(st.enabled),
  };
}
function firstOpenStep() {
  const done = stepDone();
  return (STEPS.find(([id]) => !done[id]) || STEPS[0])[0];
}

// ---------- Цель публикации (шаг 2)
const targetStatus = (t) => {
  if (!t?.type) return ['Не настроена — статьи публикуются тестово', 'warn'];
  if (t.status === 'connected') return [`Связь проверена${t.checkedAt ? ` · ${when(t.checkedAt)}` : ''}`, 'ok'];
  if (t.status === 'error') return ['Ошибка связи', 'bad'];
  if (t.status === 'warning') return ['Связь есть, но цель, похоже, выбрана неверно', 'warn'];
  return ['Сохранено, не проверено', 'warn'];
};
function targetPanel() {
  const t = site().target || {};
  const draft = S.targetDraft || { type: t.type || '', settings: { ...(t.settings || {}) } };
  S.targetDraft = draft;
  const [stText, stTone] = targetStatus(t);
  const current = `<div class="panel seo-card seo-target-now"><div class="seo-card-row"><div><p class="seo-label">Сейчас</p><h2 class="seo-card-title">${safe(t.label || TARGET_LABEL_BY_TYPE[t.type] || 'Цель не выбрана')}</h2></div><span class="seo-state ${stTone}">${safe(stText)}</span></div>
    ${t.status === 'error' && t.error ? `<p class="error">${safe(human(t.error))}</p>` : ''}${t.status === 'warning' && t.error ? `<p class="seo-warnbox" role="status">${safe(t.error)}</p>` : ''}${S.targetNote ? `<p class="hint" role="status">${safe(human(S.targetNote))}</p>` : ''}
    <div class="seo-conn-actions"><button type="button" class="btn primary" data-action="seo-detect" ${conn('ssh')?.hasSecret ? '' : 'disabled aria-describedby="seo-detect-why"'}>${icon('spark')} Найти раздел статей</button>${t.type ? '<button type="button" class="btn" data-action="seo-target-check">Проверить связь</button>' : ''}</div>
    ${conn('ssh')?.hasSecret ? '<p class="hint">Сервис посмотрит сайт по SSH и по sitemap: определит CMS и предложит, куда класть статьи. Ничего не меняет.</p>' : '<p class="hint" id="seo-detect-why">Сначала сохраните SSH-доступ на шаге «Сайт и доступ».</p>'}</div>`;
  return `${current}<div aria-live="polite" id="seo-detect" class="seo-detect-box">${detectMarkup()}</div>${targetForm(draft)}${extraCard(draft.type)}`;
}
function detectMarkup() {
  const d = S.detect;
  if (!d) return '';
  if (d.loading) return '<div class="panel seo-card seo-gap" role="status"><div class="skeleton sk-title"></div><div class="skeleton sk-120"></div><p class="hint">Смотрим сайт по SSH и sitemap…</p></div>';
  if (d.error) return `<div class="panel seo-error" role="alert"><p class="error">${safe(human(d.error))}</p><button type="button" class="btn small" data-action="seo-detect">Повторить</button></div>`;
  const cms = { wordpress: 'WordPress', modx: 'MODX', static: 'статический сайт', unknown: 'не определена' }[d.cms] || d.cms;
  const cands = (d.candidates || []).map((c, i) => `<li class="seo-cand${c.recommended ? ' rec' : ''}"><div class="seo-cand-main"><h3 class="seo-cand-title">${safe(c.title || TARGET_LABEL_BY_TYPE[c.type] || c.type)}${c.recommended ? ` ${badge('Рекомендуем', 'covered')}` : ''}</h3><p class="hint">${safe(TARGET_LABEL_BY_TYPE[c.type] || c.type)}${c.settings?.sectionSlug ? ` · /${safe(c.settings.sectionSlug)}/` : ''}${c.settings?.dir ? ` · ${safe(c.settings.dir)}` : ''}${c.settings?.postType ? ` · ${safe(c.settings.postType)}` : ''}${c.settings?.parentId ? ` · ресурс ${safe(c.settings.parentId)}` : ''}</p>${(c.why || []).length ? `<ul class="seo-list">${c.why.map((w) => `<li>${safe(w)}</li>`).join('')}</ul>` : ''}</div><button type="button" class="btn ${c.recommended ? 'primary' : ''} small" data-action="seo-target-pick" data-id="${i}">Выбрать</button></li>`).join('');
  const facts = [];
  if ((d.postTypes || []).length) facts.push(`<div><p class="seo-label">Типы записей WordPress</p><ul class="seo-facts">${d.postTypes.map((p) => `<li><code>${safe(p.name)}</code> ${safe(p.label || '')} <span class="hint">${n(p.count)}</span></li>`).join('')}</ul></div>`);
  if ((d.modxParents || []).length) facts.push(`<div><p class="seo-label">Разделы MODX</p><ul class="seo-facts">${d.modxParents.map((p) => `<li>${safe(p.pagetitle)} <code>${safe(p.alias)}</code> <span class="hint">ID ${safe(p.id)} · ${plural(p.children || 0, 'страница', 'страницы', 'страниц')}</span></li>`).join('')}</ul></div>`);
  if ((d.staticDirs || []).length) facts.push(`<div><p class="seo-label">Каталоги со статьями</p><ul class="seo-facts">${d.staticDirs.map((p) => `<li><code>${safe(p.dir)}</code> <span class="hint">${plural(p.pages || 0, 'страница', 'страницы', 'страниц')}</span></li>`).join('')}</ul></div>`);
  if ((d.sitemapSections || []).length) facts.push(`<div><p class="seo-label">Разделы в sitemap</p><ul class="seo-facts">${d.sitemapSections.map((p) => `<li><code>${safe(p.path)}</code> <span class="hint">${n(p.count)} URL</span></li>`).join('')}</ul></div>`);
  return `<section class="panel seo-card seo-gap" aria-labelledby="seo-detect-title"><div class="seo-card-row"><h2 class="seo-card-title" id="seo-detect-title">Что нашли на сайте</h2><span class="hint">CMS: <b>${safe(cms)}</b>${d.webRoot ? ` · <code>${safe(d.webRoot)}</code>` : ''}</span></div>
    ${d.webRootDetected && d.webRoot && d.webRoot !== site().webRoot ? `<div class="seo-warnbox">Нашли корень сайта: <code>${safe(d.webRoot)}</code>. Сохранить его в настройках сайта?<button type="button" class="btn small" data-action="seo-save-root">Сохранить корень</button></div>` : ''}
    ${cands ? `<ol class="seo-cands">${cands}</ol>` : '<p class="hint">Подходящих разделов не нашли — выберите цель вручную ниже.</p>'}
    ${facts.length ? `<details class="howto"><summary>Подробности проверки</summary><div class="howto-body seo-facts-grid">${facts.join('')}</div></details>` : ''}
    ${(d.notes || []).length ? `<ul class="seo-list hint">${d.notes.map((x) => `<li>${safe(human(x))}</li>`).join('')}</ul>` : ''}</section>`;
}
// Тело PUT /target из формы цели (то, что сейчас введено, а не черновик).
function targetFormBody(form) {
  const values = new FormData(form);
  const tp = values.get('type') || S.targetDraft?.type || '';
  const settings = {};
  for (const [f, , t, , , cond] of TARGET_FIELDS[tp] || []) {
    const v = String(values.get(f) ?? '').trim();
    if (!fieldVisible(cond, { transport: values.get('transport') || '' })) continue;
    if (v) settings[f] = t === 'number' ? Number(v) : v;
  }
  const body = { type: tp, settings };
  const secret = String(values.get('secret') || '').trim();
  if (secret) body.secret = secret;
  return body;
}
const sameSettings = (a = {}, b = {}) => { const keys = new Set([...Object.keys(a), ...Object.keys(b)]); return [...keys].every((k) => String(a[k] ?? '') === String(b[k] ?? '')); };
function fieldVisible(cond, settings) {
  if (!cond) return true;
  const [k, v] = cond.split('=');
  return (settings[k] || '') === v;
}
function targetFields(draft) {
  const list = TARGET_FIELDS[draft.type] || [];
  const set = draft.settings || {};
  const d = S.detect;
  const lists = { postType: (d?.postTypes || []).map((p) => [p.name, `${p.label || p.name} (${p.count ?? 0})`]), parentId: (d?.modxParents || []).map((p) => [p.id, `${p.pagetitle} — ID ${p.id}`]), dir: (d?.staticDirs || []).map((p) => [p.dir, `${p.dir} (${p.pages})`]) };
  const html = list.map(([f, label, type, ph, req, cond]) => {
    const hidden = fieldVisible(cond, set) ? '' : 'hidden';
    if (type.startsWith('transport:')) {
      const opts = type.slice(10).split('|');
      if (!set.transport) set.transport = opts[0];
      const radios = [];
      for (let i = 0; i < opts.length; i += 2) radios.push(`<label class="pill"><input type="radio" name="transport" value="${opts[i]}" ${set.transport === opts[i] ? 'checked' : ''} data-target-transport>${opts[i + 1]}</label>`);
      return `<fieldset class="seo-tf-wide"><legend>${label}</legend><div class="pills">${radios.join('')}</div></fieldset>`;
    }
    if (type.startsWith('select:')) {
      const opts = type.slice(7).split('|').map((pair) => pair.split('='));
      const value = String(set[f] ?? opts[0][0]);
      return `<label class="field" data-when="${cond || ''}" ${hidden}><span>${label}</span><select name="${f}">${opts.map(([v, l]) => `<option value="${safe(v)}" ${value === v ? 'selected' : ''}>${safe(l)}</option>`).join('')}</select></label>`;
    }
    const dl = lists[f]?.length ? `<datalist id="seo-dl-${f}">${lists[f].map(([v, l]) => `<option value="${safe(v)}">${safe(l)}</option>`).join('')}</datalist>` : '';
    return `<label class="field" data-when="${cond || ''}" ${hidden}><span>${label}${req ? '' : ' <span class="hint">(необязательно)</span>'}</span><input name="${f}" type="${type}" value="${safe(set[f] ?? '')}" placeholder="${safe(ph)}" autocomplete="off" spellcheck="false" ${dl ? `list="seo-dl-${f}"` : ''} ${req && !hidden ? 'required' : ''}>${dl}</label>`;
  }).join('');
  const sec = TARGET_SECRET[draft.type];
  const t = site().target || {};
  const secret = sec ? `<label class="field" data-when="${sec[1]}" ${fieldVisible(sec[1], set) ? '' : 'hidden'}><span>${sec[0]}</span><input name="secret" type="password" autocomplete="new-password" placeholder="${t.hasSecret && t.type === draft.type ? 'Сохранён. Введите новый, чтобы заменить' : ''}"></label>` : '';
  return list.length || secret ? `<div class="seo-grid-2 seo-tfields">${html}${secret}</div>` : '';
}
function targetForm(draft) {
  const types = TARGET_TYPES.map(([id, title, text]) => `<label class="seo-mode seo-type"><input type="radio" name="type" value="${id}" ${draft.type === id ? 'checked' : ''} data-target-type><span><b>${title}</b><span class="hint">${text}</span></span></label>`).join('');
  return `<form class="panel seo-card seo-gap" data-seo-form="target" aria-labelledby="seo-target-title"><h2 class="seo-card-title" id="seo-target-title">Куда публиковать</h2>
    <fieldset><legend class="seo-sr">Тип цели публикации</legend><div class="seo-types">${types}</div></fieldset>
    <div data-target-fields>${targetFields(draft)}</div>
    ${String(draft.type).startsWith('wp-') ? '<p class="hint" data-wp-featured-hint>Если тема показывает изображение записи и в анонсе, и в самой статье — это поведение темы. Выберите «Не ставить» или скройте его в статье стилями (пример — в «Правилах для верстальщика»).</p>' : ''}
    <p class="hint">Статьи сервиса помечаются (<code>amp_id</code>), повторная публикация обновляет ту же запись. Существующие статьи сайта сервис только читает — для перелинковки и чтобы не повторять темы.</p>
    <p class="error" role="alert" data-error hidden></p>
    <div class="seo-conn-actions"><button type="submit" class="btn primary" ${draft.type ? '' : 'disabled'}>Сохранить цель</button>${site().target?.type ? '<button type="button" class="btn text small seo-danger-text" data-action="seo-target-clear">Сбросить (тестовая публикация)</button>' : ''}</div></form>`;
}
function pluginCard(type) {
  const wp = String(type || '').startsWith('wp-') || site().cms === 'wordpress' || S.detect?.cms === 'wordpress';
  if (!wp) return '';
  return `<section class="panel seo-card seo-gap seo-plugin" aria-labelledby="seo-plugin-title"><div class="seo-card-row"><h2 class="seo-card-title" id="seo-plugin-title">WordPress-плагин AMP Content</h2>${badge('PHP 7.4+, WP 5.8+', 'planned')}</div>
    <p class="hint">Нужен для режима «Плагин AMP Content»: отдельный раздел статей, защищённые поля и отметка «изменена на сайте», если текст правили в админке.</p>
    <div class="seo-conn-actions"><a class="btn primary" href="${WP_PLUGIN_URL}" download>${icon('download')} Скачать amp-content.zip</a><a class="btn" href="${WP_RULES_URL}" target="_blank" rel="noopener">${icon('sheet')} Правила для верстальщика</a></div>
    ${howto('Как установить плагин', ['Скачайте архив <code>amp-content.zip</code>.', 'В админке WordPress: «Плагины» → «Добавить новый» → «Загрузить плагин», выберите архив и нажмите «Активировать».', '«Настройки» → «AMP Content»: задайте слаг раздела (например, <code>stati</code>) и скопируйте токен.', 'Здесь выберите «Плагин AMP Content», способ «REST API», вставьте адрес <code>https://сайт/wp-json/amp-content/v1</code> и токен.', 'Нажмите «Сохранить цель», затем «Проверить связь».'])}
    ${howto('Что можно и нельзя менять на сайте', ['Можно: шаблоны темы <code>single-amp_article.php</code>, <code>archive-amp_article.php</code>, стили, порядок блоков, виджеты.', 'Можно править текст статьи — сервис отметит её «изменена на сайте» и не перезапишет без вашего решения.', 'Нельзя: менять или удалять поля <code>amp_*</code>, тип записи и слаг раздела без перенастройки здесь.', 'Не удаляйте плагин, пока статьи в разделе плагина: сначала верните их в обычные записи (см. «Правила для верстальщика»).'])}
  </section>`;
}
const HOOK_CONTRACT_URL = '/api/seo/hook/contract';
const HOOK_RECEIVER_URL = '/api/seo/hook/amp-receiver.php';
function hookCard(type) {
  if (type !== 'hook') return '';
  return `<section class="panel seo-card seo-gap seo-plugin" aria-labelledby="seo-hook-title"><div class="seo-card-row"><h2 class="seo-card-title" id="seo-hook-title">Свой обработчик: инструкция для программиста сайта</h2></div>
    <p class="hint">Приёмник ставится на сайт один раз. Сервис вызывает его командой по SSH или POST-запросом с подписью HMAC.</p>
    <div class="seo-conn-actions"><a class="btn primary" href="${HOOK_RECEIVER_URL}" download>${icon('download')} Скачать amp-receiver.php</a><a class="btn" href="${HOOK_CONTRACT_URL}" target="_blank" rel="noopener">${icon('sheet')} Контракт хука</a></div>
    ${howto('Как подключить', ['Отдайте программисту сайта контракт и пример приёмника.', 'По SSH: положите файл на сервер, команда — <code>php /путь/amp-receiver.php</code>.', 'По HTTP: положите файл на сайт, задайте секрет (переменная <code>AMP_HOOK_SECRET</code>) и вставьте тот же секрет здесь.', 'Нажмите «Сохранить цель», затем «Проверить связь».'])}
  </section>`;
}
const extraCard = (type) => pluginCard(type) || hookCard(type);
function repaintTarget(focusSel) {
  const body = ctx.workspace.querySelector('.wizard-body');
  if (!body || (S.step || firstOpenStep()) !== 'target') return;
  body.innerHTML = targetPanel();
  if (focusSel) ctx.workspace.querySelector(focusSel)?.focus();
}

// ================= УЛУЧШЕНИЯ СЕРВИСА: «Идея или ошибка»
const FEEDBACK_KIND = { idea: ['Идея', 'planned'], bug: ['Ошибка', 'failed'] };
const FEEDBACK_STATUS = [['new', 'Новое'], ['planned', 'В планах'], ['done', 'Сделано'], ['rejected', 'Не будем']];
async function loadFeedback(key, focus) {
  S.feedback = await api('/seo/feedback');
  if (key !== ctx.state.key) return;
  paint('seo-feedback', key, feedbackMarkup(), focus);
}
function feedbackMarkup() {
  const list = S.feedback || [];
  const filter = S.feedbackFilter || 'open';
  const shown = list.filter((f) => filter === 'all' || (filter === 'open' ? ['new', 'planned'].includes(f.status) : f.kind === filter));
  const tabs = [['open', 'Открытые'], ['idea', 'Идеи'], ['bug', 'Ошибки'], ['all', 'Все']].map(([id, label]) => `<button type="button" class="seo-seg" data-action="seo-feedback-filter" data-id="${id}" aria-pressed="${filter === id}">${label} · ${list.filter((f) => id === 'all' || (id === 'open' ? ['new', 'planned'].includes(f.status) : f.kind === id)).length}</button>`).join('');
  const items = shown.map((f) => {
    const [kind, tone] = FEEDBACK_KIND[f.kind] || [f.kind, 'planned'];
    const options = FEEDBACK_STATUS.map(([id, label]) => `<option value="${id}" ${f.status === id ? 'selected' : ''}>${label}</option>`).join('');
    const where = [f.projectName, views[f.view] || ''].filter(Boolean).join(' · ');
    return `<li class="seo-pub seo-feedback-item${f.status === 'done' || f.status === 'rejected' ? ' seo-row-muted' : ''}"><div class="seo-pub-main"><p>${badge(kind, tone)} <span class="hint">${safe(when(f.createdAt))}${where ? ` · ${safe(where)}` : ''}</span></p><p class="seo-feedback-text">${safe(f.text)}</p></div>
      <div class="seo-pub-side"><label class="field seo-feedback-status"><span class="seo-sr">Статус</span><select data-seo-feedback-status data-id="${safe(f.id)}">${options}</select></label><button type="button" class="btn text small seo-danger-text" data-action="seo-feedback-delete" data-id="${safe(f.id)}">Удалить</button></div></li>`;
  }).join('');
  return `<header class="page-head seo-head"><div><h1 tabindex="-1">Улучшения сервиса</h1><p class="lede">Идеи и ошибки, оставленные кнопкой «Идея или ошибка». Хранятся в базе кабинета.</p></div><div class="seo-actions"><button type="button" class="btn primary" data-action="seo-feedback-new">${icon('plus')} Идея или ошибка</button></div></header>
    <div class="seo-segmented seo-gap" role="group" aria-label="Фильтр">${tabs}</div>
    ${items ? `<ul class="panel seo-pubs">${items}</ul>` : '<div class="panel seo-empty"><p class="hint">Здесь пока пусто.</p></div>'}`;
}
function feedbackDialog() {
  ctx.dialog.innerHTML = `<form data-seo-form="feedback"><header class="dialog-head"><h2 class="section-title" id="dialog-title">Идея или ошибка</h2>${ctx.closeButton()}</header>
    <div class="dialog-body"><fieldset class="seo-radios"><legend>Что это</legend><div class="pills"><label class="pill"><input type="radio" name="kind" value="idea" checked>Идея, улучшение</label><label class="pill"><input type="radio" name="kind" value="bug">Ошибка, баг</label></div></fieldset>
    <label class="field"><span>Опишите</span><textarea name="text" rows="5" maxlength="4000" required placeholder="Что хотелось бы улучшить или что сломалось: где, что нажали, что ожидали"></textarea></label>
    <p class="hint">Сохранится во вкладке «Улучшения сервиса» вместе с текущим сайтом и экраном.</p><p class="error" role="alert" data-error hidden></p></div>
    <footer class="dialog-foot"><button type="button" class="btn" data-action="close">Отмена</button><button type="submit" class="btn primary">Отправить</button></footer></form>`;
  ctx.dialog.showModal();
  ctx.dialog.querySelector('textarea').focus();
}

// ================= ИИ И КЛЮЧИ (общие для кабинета)
async function loadAi(key, focus) {
  [S.ai, S.aiQuota] = await Promise.all([api('/settings/ai'), api('/settings/ai/quota').catch((error) => ({ available: false, note: error.message }))]);
  if (S.aiTab === 'usage') await loadUsage();
  if (key !== ctx.state.key) return;
  paint('seo-ai', key, aiMarkup(), focus);
}
const usageQuery = (extra = {}) => new URLSearchParams(Object.entries({ ...S.usageFilter, ...extra }).filter(([, v]) => v)).toString();
async function loadUsage() {
  S.usageFilter ||= {};
  try { S.usage = await api(`/settings/ai/usage?${usageQuery()}`); } catch (error) { S.usage = { error: error.message }; }
}

// Баланс (расчётный) и расход статьи — для экрана утверждения и «ИИ и ключи».
const tokens = (v) => num.format(Math.round(v || 0));
function balanceLine(b) {
  if (!b) return '<span class="hint">Остаток не считается: задайте «Пакет токенов» в разделе «ИИ и ключи».</span>';
  return `<span class="${b.remaining < 0 ? 'error' : ''}">Остаток ≈ <b>${tokens(b.remaining)}</b> из ${tokens(b.tokenPackage)} токенов</span> <span class="hint">(расчётный${b.periodStart ? `, с ${safe(b.periodStart)}` : ''})</span>`;
}
function tokensMarkup(a) {
  const t = a?.tokens;
  if (!t) return '';
  return `<div class="seo-tokens" id="seo-tokens"><p class="seo-label">Токены</p>
    <p>На эту статью: <b>${tokens(t.totalTokens)}</b> токенов <span class="hint">(вход ${tokens(t.text.tokensIn)}, выход ${tokens(t.text.tokensOut)}; запросов ${num.format(t.text.requests)})</span>${t.images ? `, картинок: <b>${num.format(t.images)}</b>` : ''}</p>
    <p>${balanceLine(a.balance)}</p></div>`;
}

function usageMarkup() {
  const u = S.usage;
  if (!u) return '<p class="hint" role="status">Загружаем расход…</p>';
  if (u.error) return `<p class="error" role="alert">${safe(u.error)}</p>`;
  const f = S.usageFilter || {};
  const perDay = new Map();
  for (const row of u.days) perDay.set(row.date, (perDay.get(row.date) || 0) + row.tokensIn + row.tokensOut);
  const max = Math.max(1, ...perDay.values());
  const bars = [...perDay].map(([date, value]) => `<li title="${safe(date)}: ${tokens(value)} токенов"><span class="seo-bar" style="height:${Math.max(2, Math.round((value / max) * 100))}%"></span><span class="seo-bar-label">${safe(date.slice(5))}</span></li>`).join('');
  const t = u.totals;
  const rows = u.days.map((row) => `<tr><td>${safe(row.date)}</td><td>${safe(row.projectName)}</td><td class="num">${tokens(row.tokensIn)}</td><td class="num">${tokens(row.tokensOut)}</td><td class="num">${tokens(row.tokensIn + row.tokensOut)}</td><td class="num">${num.format(row.images)}</td></tr>`).join('');
  const options = (u.projects || []).map((p) => `<option value="${safe(p.id)}" ${f.projectId === p.id ? 'selected' : ''}>${safe(p.name)}</option>`).join('');
  return `<form class="panel seo-card seo-gap seo-usage-filter" data-seo-form="usage"><div class="seo-grid-3">
      <label class="field"><span>С</span><input type="date" name="from" value="${safe(u.from)}"></label>
      <label class="field"><span>По</span><input type="date" name="to" value="${safe(u.to)}"></label>
      <label class="field"><span>Сайт</span><select name="projectId"><option value="">Все сайты</option>${options}</select></label></div>
    <div class="seo-conn-actions"><button type="submit" class="btn small">Показать</button><a class="btn small" href="/api/settings/ai/usage?${usageQuery({ from: u.from, to: u.to, format: 'csv' })}" download>${icon('download')} CSV</a></div></form>
  <section class="panel seo-card seo-gap" aria-labelledby="seo-usage-title"><h2 class="seo-card-title" id="seo-usage-title">Итоги за период</h2>
    <div class="seo-usage-totals"><div><span class="seo-label">Токены всего</span><b>${tokens(t.tokensIn + t.tokensOut)}</b></div><div><span class="seo-label">Вход / выход</span><b>${tokens(t.tokensIn)} / ${tokens(t.tokensOut)}</b></div><div><span class="seo-label">Картинки</span><b>${num.format(t.images)}</b></div><div><span class="seo-label">Запросы</span><b>${num.format(t.requests)}</b></div></div>
    <p>${balanceLine(u.balance)}</p>
    ${bars ? `<ol class="seo-bars" aria-label="Токены по дням">${bars}</ol>` : '<p class="hint">За период расхода нет.</p>'}
  </section>
  ${rows ? `<section class="panel seo-card" aria-labelledby="seo-usage-days"><h2 class="seo-card-title" id="seo-usage-days">По дням и сайтам</h2><div class="seo-table-wrap" tabindex="0" role="region" aria-label="Расход по дням"><table class="seo-table"><thead><tr><th scope="col">Дата (UTC)</th><th scope="col">Сайт</th><th scope="col">Вход</th><th scope="col">Выход</th><th scope="col">Всего</th><th scope="col">Картинки</th></tr></thead><tbody>${rows}</tbody></table></div></section>` : ''}`;
}
function aiMarkup() {
  const tabs = `<div class="seo-segmented seo-gap" role="tablist" aria-label="Раздел">${[['settings', 'Настройки'], ['usage', 'Расход']].map(([id, label]) => `<button type="button" role="tab" class="seo-seg" data-action="seo-ai-tab" data-id="${id}" aria-selected="${(S.aiTab || 'settings') === id}" aria-pressed="${(S.aiTab || 'settings') === id}">${label}</button>`).join('')}</div>`;
  if (S.aiTab === 'usage') return `<header class="page-head"><div><h1 tabindex="-1">ИИ и ключи</h1><p class="lede">Расход токенов и картинок по дням и сайтам — по данным ответов Z.AI, которые получил сервис.</p></div></header>${tabs}${usageMarkup()}`;
  return aiSettingsMarkup(tabs);
}
function aiSettingsMarkup(tabs) {
  const a = { apiKey: {}, presets: {}, images: {}, ...(S.ai || {}) };
  const key = a.apiKey || {};
  const keyText = key.saved ? `Сохранён ${safe(key.mask || '')}${key.source === 'env' ? ' · из переменной окружения' : ''}` : 'Ключ не задан — тексты делает демо-генератор';
  const keyTone = key.saved ? (a.checkStatus === 'error' ? 'bad' : a.checkStatus === 'ok' ? 'ok' : 'warn') : 'off';
  const presetNames = { general: ['Обычный API', 'Оплата по токенам'], coding: ['Coding Plan', 'Подписка Z.AI Coding'], custom: ['Свой адрес', 'Прокси или совместимый API'] };
  const preset = a.baseUrlPreset || 'general';
  const presets = Object.entries(presetNames).map(([id, [t, h]]) => `<label class="seo-mode"><input type="radio" name="baseUrlPreset" value="${id}" ${preset === id ? 'checked' : ''} data-ai-preset><span><b>${t}</b><span class="hint">${safe(a.presets?.[id] || h)}</span></span></label>`).join('');
  const efforts = [['low', 'Быстро'], ['high', 'Глубже'], ['max', 'Максимум']].map(([id, t]) => `<label class="pill"><input type="radio" name="reasoningEffort" value="${id}" ${(a.reasoningEffort || 'high') === id ? 'checked' : ''}>${t}</label>`).join('');
  const img = a.images || {};
  const checked = S.aiCheck ? (S.aiCheck.ok ? `<p class="seo-okbox" role="status">${safe(S.aiCheck.note || 'Ключ работает.')}${S.aiCheck.model ? ` Модель ${safe(S.aiCheck.model)}` : ''}${S.aiCheck.latencyMs ? `, ответ за ${num.format(S.aiCheck.latencyMs)} мс` : ''}.</p>` : `<p class="seo-warnbox" role="alert">${safe(human(S.aiCheck.error) || 'Проверка не прошла.')}</p>`) : '';
  return `<header class="page-head"><div><h1 tabindex="-1">ИИ и ключи</h1><p class="lede">Общие настройки для всего кабинета: их используют статьи для сайта и пакеты постов. Настройки здесь главнее переменных окружения.</p></div></header>
  ${tabs}<form data-seo-form="ai" class="seo-ai" novalidate>
    <section class="panel seo-card" aria-labelledby="seo-ai-key"><div class="seo-card-row"><h2 class="seo-card-title" id="seo-ai-key">Ключ API</h2><span class="seo-state ${keyTone}" data-ai-keystate>${keyText}</span></div>
      <div class="seo-grid-2"><label class="field"><span>Провайдер</span><select name="provider"><option value="zai" selected>Z.AI (GLM)</option></select></label>
      <label class="field"><span>API-ключ</span><input name="apiKey" type="password" autocomplete="new-password" spellcheck="false" placeholder="${key.saved ? 'Сохранён. Введите новый, чтобы заменить' : 'Вставьте ключ Z.AI'}"></label></div>
      <div class="seo-conn-actions"><button type="button" class="btn" data-action="seo-ai-check">${icon('check')} Проверить ключ</button>${key.saved && key.source === 'db' ? '<button type="button" class="btn text small seo-danger-text" data-action="seo-ai-delkey">Удалить ключ</button>' : ''}<span class="hint">Тестовый запрос — несколько токенов.</span></div>
      <div data-ai-check aria-live="polite">${checked}</div>
      ${howto('Как получить ключ Z.AI', ['Войдите в кабинет <a href="https://z.ai/manage-apikey/apikey-list" target="_blank" rel="noopener">Z.AI</a>.', 'Откройте «API Keys» и создайте ключ.', 'Если у вас подписка Coding Plan — выберите ниже адрес «Coding Plan».', 'Вставьте ключ, нажмите «Проверить ключ», затем «Сохранить».'])}
    </section>
    <section class="panel seo-card" aria-labelledby="seo-ai-text"><h2 class="seo-card-title" id="seo-ai-text">Тексты</h2>
      <fieldset><legend>Адрес API</legend><div class="seo-modes seo-modes-3">${presets}</div></fieldset>
      <label class="field" data-ai-custom ${preset === 'custom' ? '' : 'hidden'}><span>Свой адрес API</span><input name="baseUrl" type="url" value="${safe(a.baseUrl || '')}" placeholder="https://…" spellcheck="false"></label>
      <div class="seo-grid-2"><label class="field"><span>Модель текстов</span><input name="textModel" value="${safe(a.textModel || 'glm-5.3')}" list="seo-ai-models" spellcheck="false"><datalist id="seo-ai-models"><option value="glm-5.3"><option value="glm-5"><option value="glm-4.6"></datalist></label>
      <label class="field"><span>Лимит ответа, токенов</span><input name="maxTokens" type="number" min="1024" max="131072" step="1024" value="${safe(a.maxTokens || 16384)}"></label></div>
      <fieldset><legend>Глубина рассуждения</legend><div class="pills">${efforts}</div><p class="hint">Глубже — качественнее и дольше; «Максимум» заметно дороже.</p></fieldset>
    </section>
    <section class="panel seo-card" aria-labelledby="seo-ai-img"><h2 class="seo-card-title" id="seo-ai-img">Картинки</h2>
      <label class="seo-switch"><input type="checkbox" role="switch" name="imagesEnabled" ${img.enabled ? 'checked' : ''}><span class="seo-switch-track" aria-hidden="true"></span><span><b>Генерировать картинки</b><span class="hint">Обложка и главный экран статьи. Выключено — ставится шаблонная картинка.</span></span></label>
      <div class="seo-grid-2"><label class="field"><span>Модель картинок</span><input name="imageModel" value="${safe(img.model || 'glm-image')}" spellcheck="false"></label>
      <label class="field"><span>Лимит в месяц</span><input name="monthlyLimit" type="number" min="0" max="1000" value="${safe(img.monthlyLimit ?? 30)}"></label></div>
    </section>
    <section class="panel seo-card" aria-labelledby="seo-ai-balance"><h2 class="seo-card-title" id="seo-ai-balance">Баланс</h2>
      ${S.aiQuota?.account || S.aiQuota?.available ? `${accountMarkup(S.aiQuota.account)}${quotaMarkup(S.aiQuota)}<p class="hint">Баланс и квота — по API Z.AI${S.aiQuota.checkedAt ? `, обновлено ${safe(when(S.aiQuota.checkedAt))}` : ''}.</p>` : `<p class="hint">${safe(human(S.aiQuota?.note || ''))}</p>`}
      <p class="hint">Ниже — расчётный остаток по пакету токенов: пакет минус токены, которые сервис учёл с даты начала периода (тексты, перегенерации, пакеты постов).</p>
      <div class="seo-grid-2"><label class="field"><span>Пакет токенов</span><input name="tokenPackage" type="number" min="0" step="1000" value="${safe(a.tokenPackage || '')}" placeholder="например 10000000"></label>
      <label class="field"><span>Дата начала периода</span><input name="periodStart" type="date" value="${safe(a.periodStart || '')}"></label></div>
      <p>${balanceLine(a.balance)}</p>
    </section>
    <p class="error" role="alert" data-error hidden></p>
    <div class="seo-savebar"><span class="hint">${a.updatedAt ? `Изменено ${safe(when(a.updatedAt))}` : 'Ещё не сохранялось'}</span><button type="submit" class="btn primary">Сохранить настройки ИИ</button></div>
  </form>`;
}

function connCard({ kind, name, note, fields, secret }) {
  const any = connAny(kind) || {};
  const c = conn(kind);
  const set = c?.settings || {};
  const [text, tone] = connStatus(c);
  const saved = c?.hasSecret;
  const d = phDomain();
  const cmsFields = site().target?.type ? [] : (CMS_FIELDS[site().cms] || []);
  const list = kind === 'ssh' ? [...fields(d), ...cmsFields] : fields(d);
  const input = ([f, label, type, ph]) => type.startsWith('select:')
    ? `<label class="field"><span>${label}</span><select name="${f}">${type.slice(7).split('|').map((pair) => { const [v, l] = pair.split('='); return `<option value="${safe(v)}" ${String(set[f] ?? '') === v ? 'selected' : ''}>${safe(l)}</option>`; }).join('')}</select></label>`
    : `<label class="field"><span>${label}</span><input name="${f}" type="${type}" value="${safe(set[f] ?? '')}" placeholder="${safe(ph)}" autocomplete="off" spellcheck="false" ${type === 'number' ? `min="${f === 'port' ? 1 : 0}" max="${f === 'port' ? 65535 : 99999999}"` : ''}></label>`;
  const inputs = kind === 'ssh'
    ? `<div class="seo-grid-ssh">${fields(d).map(input).join('')}</div>${cmsFields.length ? `<div class="seo-grid-2">${cmsFields.map(input).join('')}</div><p class="hint">Поля для ${CMS[site().cms]}. Удобнее задать их на шаге «Цель публикации».</p>` : ''}`
    : list.map(input).join('');
  let secretField = '';
  const keep = saved ? 'Сохранён. Введите новый, чтобы заменить' : '';
  if (kind === 'ssh') {
    const auth = set.authType || 'key';
    secretField = `<label class="field"><span>Авторизация</span><select name="authType" data-seo-auth><option value="key" ${auth === 'key' ? 'selected' : ''}>SSH-ключ</option><option value="password" ${auth === 'password' ? 'selected' : ''}>Пароль</option></select></label>
      <label class="field" data-auth="key" ${auth === 'key' ? '' : 'hidden'}><span>Приватный ключ</span><textarea name="secretKey" rows="3" class="seo-code" autocomplete="off" spellcheck="false" placeholder="${saved ? 'Сохранён. Вставьте новый, чтобы заменить' : '-----BEGIN OPENSSH PRIVATE KEY-----'}"></textarea></label>
      <label class="field" data-auth="password" ${auth === 'password' ? '' : 'hidden'}><span>Пароль</span><input name="secretPassword" type="password" autocomplete="new-password" placeholder="${keep}"></label>`;
  } else if (secret) {
    const [label, type] = secret;
    secretField = type === 'textarea'
      ? `<label class="field"><span>${label}</span><textarea name="secret" rows="2" class="seo-code" autocomplete="off" spellcheck="false" placeholder="${saved ? 'Сохранён. Вставьте новый, чтобы заменить' : ''}"></textarea></label>`
      : `<label class="field"><span>${label}</span><input name="secret" type="password" autocomplete="new-password" placeholder="${keep}"></label>`;
  }
  const noteText = human(c?.note || any.note);
  const detail = c?.status === 'error' && c.error ? `<p class="error">${safe(human(c.error))}</p>` : noteText && c ? `<p class="hint seo-conn-note">${safe(noteText)}</p>` : '';
  return `<form class="panel seo-conn" data-seo-form="conn" data-kind="${kind}" aria-labelledby="seo-conn-${kind}">
    <div class="seo-card-row"><h3 class="seo-conn-title" id="seo-conn-${kind}">${name}</h3><span class="seo-state ${tone}" data-conn-state>${safe(text)}</span></div>
    ${detail}${note ? `<p class="hint">${note}</p>` : ''}
    ${HOWTO[kind] ? howto(`Как подключить: ${name}`, HOWTO[kind]) : ''}
    ${inputs}${secretField}${kind === 'topvisor' ? `<div data-tv-picker>${topvisorPicker(set)}</div>` : ''}
    ${kind === 'wordstat' || secret || kind === 'ssh' ? `<p class="hint">${saved ? 'Секрет сохранён.' : 'Секрет не сохранён.'}</p>` : ''}
    <p class="error" role="alert" data-error hidden></p>
    <div class="seo-conn-actions"><button type="submit" class="btn primary small">Сохранить</button>${c ? `<button type="button" class="btn small" data-action="seo-conn-check" data-id="${kind}">Проверить</button><button type="button" class="btn text small seo-danger-text" data-action="seo-conn-delete" data-id="${kind}">Отключить</button>` : ''}</div></form>`;
}

// Топвизор: «Загрузить проекты» → выбор проекта и регионов (индексы region.index); пишет в поля projectId/regionIndexes.
function topvisorPicker(set) {
  const list = S.tvProjects;
  const button = '<button type="button" class="btn small" data-action="seo-tv-projects">Загрузить проекты</button>';
  if (!list) return `<div class="seo-conn-actions">${button}<span class="hint">Подставит ID проекта и регионы из вашего аккаунта.</span></div>`;
  if (list.error) return `<div class="seo-conn-actions">${button}</div><p class="error">${safe(list.error)}</p>`;
  if (!list.projects?.length) return `<div class="seo-conn-actions">${button}</div><p class="hint">${safe(list.note || 'Проектов не нашлось.')}</p>`;
  const current = String(set.projectId || S.tvProject || '');
  const project = list.projects.find((item) => String(item.id) === current);
  const chosen = String(set.regionIndexes || '').split(',').filter(Boolean);
  return `<div class="seo-tv">
    <label class="field"><span>Проект Топвизора</span><select data-tv-project><option value="">— выберите —</option>${list.projects.map((item) => `<option value="${item.id}" ${String(item.id) === current ? 'selected' : ''}>${safe(item.name)}${item.site ? ` · ${safe(item.site)}` : ''}</option>`).join('')}</select></label>
    ${project ? `<fieldset class="field"><legend>Регионы (поисковик · регион)</legend>${project.regions.map((region) => `<label class="seo-check"><input type="checkbox" data-tv-region value="${region.index}" ${chosen.includes(String(region.index)) ? 'checked' : ''}> ${safe(region.searcher)} · ${safe(region.name)}</label>`).join('') || '<p class="hint">В проекте нет регионов.</p>'}</fieldset>` : ''}
  </div>`;
}

function sshTools() {
  const ssh = conn('ssh');
  if (!ssh?.hasSecret) return `<div class="panel seo-empty"><span class="seo-empty-icon" aria-hidden="true">${icon('folder')}</span><p class="hint">Сохраните SSH-доступ выше — здесь появятся просмотр файлов сайта и выполнение команд.</p></div>`;
  const warn = ssh.status === 'connected' ? '' : `<p class="seo-warnbox seo-gap">SSH ещё не ${ssh.status === 'error' ? 'работает' : 'проверен'}: нажмите «Проверить» в карточке выше. Файлы откроются по кнопке «Открыть».</p>`;
  return `${warn}<div class="seo-columns seo-ssh">${filesPanel()}${execPanel()}</div>`;
}

function filesPanel() {
  const { path, entries, file, error, loading } = S.ssh;
  let body = '';
  if (loading) body = '<p class="hint seo-pad" role="status">Загружаем…</p>';
  else if (error) body = `<p class="error seo-pad" role="alert">${safe(human(error))}</p>`;
  else if (file) {
    body = `<form data-seo-form="file" class="seo-file"><label class="field"><span>Файл ${safe(file.path)}</span><textarea name="content" rows="16" class="seo-code" spellcheck="false">${safe(file.content)}</textarea></label>
      <p class="error" role="alert" data-error hidden></p><div class="seo-conn-actions"><button type="submit" class="btn primary small">Сохранить файл</button><button type="button" class="btn small" data-action="seo-ssh-up">Закрыть файл</button><span class="hint">Перед записью сервис сделает резервную копию.</span></div></form>`;
  } else if (entries) {
    const sorted = [...entries].sort((x, y) => (x.type === 'dir' ? 0 : 1) - (y.type === 'dir' ? 0 : 1) || x.name.localeCompare(y.name));
    body = sorted.length ? `<ul class="seo-files">${sorted.map((e) => `<li><button type="button" class="seo-file-row" data-action="seo-ssh-open" data-id="${safe(e.name)}" data-type="${safe(e.type)}">${icon(e.type === 'dir' ? 'folder' : 'sheet')}<span>${safe(e.name)}${e.type === 'dir' ? '/' : ''}</span><span class="hint">${e.type === 'dir' ? 'папка' : e.size != null ? fileSize(e.size) : ''}</span></button></li>`).join('')}</ul>` : '<p class="hint seo-pad">Папка пуста.</p>';
  } else body = '<p class="hint seo-pad">Укажите путь и нажмите «Открыть».</p>';
  return `<section class="panel seo-card" aria-labelledby="seo-files-title"><h3 class="seo-card-title" id="seo-files-title">Файлы сайта</h3>
    <form data-seo-form="path" class="seo-path"><button type="button" class="icon-button" data-action="seo-ssh-up" aria-label="На уровень выше" title="На уровень выше" ${path === '/' && !file ? 'disabled' : ''}>${icon('back')}</button><label class="field seo-grow"><span class="seo-sr">Путь на сервере</span><input name="path" value="${safe(path)}" spellcheck="false" autocomplete="off"></label><button type="submit" class="btn small">Открыть</button></form>
    <div class="seo-files-body" aria-live="polite">${body}</div></section>`;
}
const fileSize = (b) => (b < 1024 ? `${b} Б` : b < 1048576 ? `${(b / 1024).toFixed(1)} КБ` : `${(b / 1048576).toFixed(1)} МБ`);

function execPanel() {
  const out = S.ssh.output;
  const result = out ? `<div class="seo-exec-out"><p class="hint">Код выхода: <strong class="${out.code === 0 ? 'seo-ok-text' : 'seo-bad-text'}">${safe(out.code)}</strong></p><pre class="seo-pre" tabindex="0" aria-label="Вывод команды">${safe(out.stdout || '')}${out.stderr ? `<span class="seo-stderr">${safe(out.stderr)}</span>` : ''}${!out.stdout && !out.stderr ? '(пустой вывод)' : ''}</pre></div>` : '';
  return `<section class="panel seo-card" aria-labelledby="seo-exec-title"><h3 class="seo-card-title" id="seo-exec-title">Команда на сервере</h3>
    <form data-seo-form="exec" class="seo-exec"><label class="field"><span>Команда</span><input name="command" required spellcheck="false" autocomplete="off" placeholder="ls -la ${safe(site().webRoot || '~')}" class="seo-code" value="${safe(S.ssh.command || '')}"></label>
    <p class="error" role="alert" data-error hidden></p><div class="seo-conn-actions"><button type="submit" class="btn primary small">Выполнить</button><span class="hint">Перед запуском спросим подтверждение. До 20 секунд, вывод до 64 КБ.</span></div></form>${result}</section>`;
}

async function sshOpen(path) {
  S.ssh.loading = true; S.ssh.error = ''; S.ssh.path = path;
  repaintFiles();
  try {
    const res = await api(P(`/ssh/files?path=${encodeURIComponent(path)}`));
    S.ssh.path = res.path || path;
    if (typeof res.content === 'string') S.ssh.file = { path: S.ssh.path, content: res.content };
    else { S.ssh.file = null; S.ssh.entries = res.entries || []; }
  } catch (error) { S.ssh.error = error.message; }
  S.ssh.loading = false;
  repaintFiles();
}
function repaintFiles() {
  const panel = ctx.workspace.querySelector('#seo-files-title')?.closest('section');
  if (!panel) return;
  const hadFocus = panel.contains(document.activeElement);
  panel.outerHTML = filesPanel();
  if (hadFocus) ctx.workspace.querySelector('#seo-files-title')?.closest('section')?.querySelector('.seo-file-row, textarea, input[name="path"]')?.focus();
}
const parentPath = (p) => { const t = p.replace(/\/+$/, ''); const i = t.lastIndexOf('/'); return i <= 0 ? '/' : t.slice(0, i); };
const joinPath = (p, name) => `${p.replace(/\/+$/, '')}/${name}`;

// ================= ДЕЙСТВИЯ
async function approveNow(id) {
  const a = S.articles.find((x) => x.id === id) || S.article;
  const t = await publishTarget(id);
  const full = S.article?.id === id && S.article.tokens ? S.article : await api(`/seo/articles/${id}`).catch(() => null);
  const ok = await confirmDialog({ title: 'Опубликовать сейчас?', body: `<p>«${safe(a?.title || '')}» выйдет сразу, без ожидания слота.</p>${targetMarkup(t)}${tokensMarkup(full)}`, confirm: targetLabel(t, 'Опубликовать на сайте', 'Опубликовать тестово') });
  if (!ok) return false;
  await api(`/seo/articles/${id}/approve`, 'POST', { when: 'now' });
  S.watch.add(id);
  notify('Публикуем… Результат появится здесь.');
  return true;
}

export async function click(action, button) {
  if (views[action]) return ctx.navigate(action);
  if (button.hasAttribute('data-sheet') && ctx.dialog.open) ctx.dialog.close();
  const { id } = button.dataset;
  if (action === 'seo-tab' || action === 'seo-tab-retry') {
    if (action === 'seo-tab') { S.tab = id; S.showAll = false; } else delete S.tabRows[S.tab];
    const panel = ctx.workspace.querySelector('.seo-analysis');
    if (panel) {
      const key = ctx.state.key;
      panel.outerHTML = analysisPanel();
      ctx.workspace.querySelector(`#seo-tab-${S.tab}`)?.focus();
      try { await loadTab(S.tab); } catch (error) { S.tabRows[S.tab] = { error }; }
      if (key !== ctx.state.key) return;
      const tp = ctx.workspace.querySelector('#seo-tabpanel');
      if (tp) tp.innerHTML = tabContent();
    }
    return;
  }
  if (action === 'seo-show-all') {
    S.showAll = true;
    const tp = ctx.workspace.querySelector('#seo-tabpanel');
    if (tp) { tp.innerHTML = tabContent(); tp.querySelector('.seo-table-wrap')?.focus(); }
    return;
  }
  if (action === 'seo-cluster-restore') {
    button.disabled = true;
    const res = await api(P(`/clusters/${encodeURIComponent(id)}/restore`), 'POST', {});
    const row = S.tabRows.clusters?.rows.find((c) => c.id === id);
    if (row) row.status = res?.status || 'need_article';
    delete S.tabRows.positions;
    const tp = ctx.workspace.querySelector('#seo-tabpanel');
    if (tp) { tp.innerHTML = tabContent(); tp.querySelector('.seo-table-wrap')?.focus(); }
    notify('Тема вернулась в список и снова может попасть в план.');
    return;
  }
  if (action === 'seo-analyze') {
    button.disabled = true;
    try {
      await api(P('/analysis'), 'POST', {});
      notify('Анализ запущен.');
    } catch (error) {
      if (!/идёт/.test(error.message)) throw error;
      notify('Анализ уже идёт.');
    }
    S.tabRows = {};
    return reload('h1');
  }
  if (action === 'seo-plan') return planDialog();
  if (action === 'seo-pick') {
    if (S.current === id) return;
    S.current = id;
    S.kwOpen = false;
    setArticleParam(id);
    ctx.workspace.querySelectorAll('.seo-queue-item').forEach((b) => b.setAttribute('aria-current', String(b.dataset.id === id)));
    ctx.workspace.querySelector('#seo-preview')?.setAttribute('aria-busy', 'true');
    const article = normArticle(await api(`/seo/articles/${id}`));
    if (S.current !== id) return;
    S.article = article;
    refreshReviewParts();
    if (window.matchMedia('(max-width: 900px)').matches) ctx.workspace.querySelector('#seo-preview')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action === 'seo-kw-more') {
    S.kwOpen = true;
    const facts = ctx.workspace.querySelector('#seo-facts');
    if (facts) { facts.outerHTML = factsMarkup(); const last = ctx.workspace.querySelector('#seo-facts .seo-chips li:last-child'); last?.setAttribute('tabindex', '-1'); last?.focus(); }
    return;
  }
  if (action === 'seo-scope' || action === 'seo-target') {
    if (action === 'seo-scope') S.scope = id; else S.target = id;
    const form = button.closest('form');
    form.querySelectorAll(`[data-action="${action}"]`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === id)));
    const all = form.querySelector('[data-scope-all]');
    if (all) all.hidden = S.scope !== 'all';
    form.querySelector('[type="submit"]').disabled = S.article?.status === 'generating' && S.scope === 'one';
    return;
  }
  if (action === 'seo-focus-refine') {
    const ta = ctx.workspace.querySelector('[data-seo-form="refine"] textarea');
    ta?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    ta?.focus({ preventScroll: true });
    return;
  }
  if (action === 'seo-more') return moreSheet();
  if (action === 'seo-regen' || action === 'seo-regen-images') {
    button.disabled = true;
    const images = action === 'seo-regen-images';
    const role = button.dataset.role;
    await api(`/seo/articles/${id}/regenerate`, 'POST', images ? { target: 'images', ...(role ? { roles: [role] } : {}), note: role || button.hasAttribute('data-published') || S.articles.find((x) => x.id === id)?.imagesProblem ? '' : 'Обновить картинки под новый заголовок' } : { target: 'both', note: '' });
    if (ctx.dialog.open) ctx.dialog.close();
    notify(images ? (role ? `Перерисовываем ${role === 'cover' ? 'обложку' : 'главный экран'}, вторая картинка остаётся.` : 'Перерисовываем картинки.') : 'Генерируем статью заново.');
    return reload();
  }
  if (action === 'seo-approve') {
    button.disabled = true;
    try {
      await api(`/seo/articles/${id}/approve`, 'POST', { when: 'slot' });
    } finally { button.disabled = false; }
    notify('Статья утверждена и выйдет в ближайший слот.');
    S.note = '';
    return reload();
  }
  if (action === 'seo-approve-now' || action === 'seo-retry') {
    if (!await approveNow(id)) return;
    return reload();
  }
  if (action === 'seo-approve-all') {
    const list = S.articles.filter((a) => a.status === 'review');
    const t = await publishTarget(list[0]?.id);
    const slots = (site().nextSlots || []).slice(0, list.length).map((v) => when(v)).filter(Boolean);
    const ok = await confirmDialog({
      title: `Утвердить ${plural(list.length, 'статью', 'статьи', 'статей')}?`,
      body: `<p>Статьи выйдут по расписанию, по одной в слот${slots.length ? `: ${safe(slots.join(', '))}${list.length > slots.length ? ' и дальше' : ''}` : ''}.</p>${targetMarkup(t)}`,
      confirm: 'Утвердить все',
    });
    if (!ok) return;
    let done = 0;
    let lastError = '';
    for (const a of list) { try { await api(`/seo/articles/${a.id}/approve`, 'POST', { when: 'slot' }); done += 1; } catch (error) { lastError = error.message; } }
    notify(done === list.length ? `Утверждено: ${done}.` : `Утверждено ${done} из ${list.length}. ${lastError}`);
    return reload('h1');
  }
  if (action === 'seo-reject') {
    const a = S.articles.find((x) => x.id === id) || S.article;
    const values = await confirmDialog({
      title: 'Отклонить статью?', danger: true, confirm: 'Отклонить',
      body: `<p>«${safe(a?.title || '')}» уйдёт из очереди.</p><fieldset class="seo-radios"><legend>Что делать с темой</legend>
        <label class="seo-mode"><input type="radio" name="returnCluster" value="0" checked><span><b>Больше не предлагать эту тему</b><span class="hint">Вернуть можно во вкладке «Кластеры и спрос».</span></span></label>
        <label class="seo-mode"><input type="radio" name="returnCluster" value="1"><span><b>Предложить тему заново</b><span class="hint">Сервис позже подготовит по ней другую статью.</span></span></label></fieldset>`,
    });
    if (!values) return;
    const returnCluster = values.get('returnCluster') === '1';
    await api(`/seo/articles/${id}/reject`, 'POST', { returnCluster });
    delete S.tabRows.clusters; delete S.tabRows.positions;
    notify(returnCluster ? 'Статья отклонена, тема вернётся в план.' : 'Статья отклонена, тема больше не предлагается.');
    return reload();
  }
  if (action === 'seo-edit') return editDialog();
  if (action === 'seo-sync') {
    button.disabled = true;
    S.sync = await api(P('/sync'), 'POST', {});
    return void loadPublished(ctx.state.key);
  }
  if (action === 'seo-forget') {
    const a = S.articles.find((x) => x.id === id);
    const ok = await confirmDialog({ title: 'Удалить из сервиса?', danger: true, confirm: 'Удалить из сервиса',
      body: `<p>«${safe(a?.title || '')}» удалится из списка вместе с картинками. На сайте статьи нет — там ничего не меняется. Запросы темы вернутся в анализ: по ним можно подобрать и сгенерировать статью заново.</p>` });
    if (!ok) return;
    await api(`/seo/articles/${id}`, 'DELETE', { fromSite: false });
    notify('Статья удалена из сервиса. Тема снова доступна в «Подобрать темы».');
    delete S.tabRows.clusters;
    return reload('h1');
  }
  if (action === 'seo-delete') {
    if (await deleteArticle(id)) return reload('h1');
    return;
  }
  if (action === 'seo-push-images') {
    button.disabled = true;
    try { await api(`/seo/articles/${id}/push-images`, 'POST', {}); } finally { button.disabled = false; }
    if (ctx.dialog.open) ctx.dialog.close();
    notify('Отправляем картинки на сайт. Текст статьи не меняется.');
    return reload();
  }
  if (action === 'seo-pub-images') {
    S.article = normArticle(await api(`/seo/articles/${id}`));
    S.pubImages = id;
    return pubImagesDialog();
  }
  if (action === 'seo-feedback-new') return feedbackDialog();
  if (action === 'seo-feedback-filter') { S.feedbackFilter = id; return void paint('seo-feedback', ctx.state.key, feedbackMarkup(), `[data-action="seo-feedback-filter"][data-id="${id}"]`); }
  if (action === 'seo-feedback-delete') {
    const ok = await confirmDialog({ title: 'Удалить запись?', body: '<p>Идея или ошибка удалится из списка.</p>', confirm: 'Удалить', danger: true });
    if (!ok) return;
    await api(`/seo/feedback/${id}`, 'DELETE');
    S.feedback = S.feedback.filter((f) => f.id !== id);
    return void paint('seo-feedback', ctx.state.key, feedbackMarkup(), 'h1');
  }
  if (action === 'seo-balances-refresh') {
    S.balances = null;
    const box = ctx.workspace.querySelector('#seo-balances');
    if (box) box.outerHTML = balancesPanel();
    return loadBalances(ctx.state.key, true);
  }
  if (action === 'seo-pub-edit') {
    S.article = normArticle(await api(`/seo/articles/${id}`));
    S.pubEditing = id;
    return editDialog();
  }
  if (action === 'seo-step') {
    S.step = id;
    const key = ctx.state.key;
    paint('seo-settings', key, settingsMarkup());
    ctx.workspace.querySelector('.wizard')?.scrollIntoView({ block: 'nearest' });
    ctx.workspace.querySelector(`.wizard-step[data-id="${id}"]`)?.focus({ preventScroll: true });
    if (id === 'access' && site().webRoot && conn('ssh')?.status === 'connected' && !S.ssh.entries && !S.ssh.file) void sshOpen(S.ssh.path);
    return;
  }
  if (action === 'seo-detect') {
    S.detect = { loading: true };
    const box = ctx.workspace.querySelector('#seo-detect');
    if (box) box.innerHTML = detectMarkup();
    try { S.detect = await api(P('/detect-target'), 'POST', {}); } catch (error) { S.detect = { error: error.message }; }
    const rec = S.detect.candidates?.find((c) => c.recommended);
    if (rec && !site().target?.type) S.targetDraft = { type: rec.type, settings: { ...(rec.settings || {}) } };
    repaintTarget('#seo-detect-title, #seo-detect .error');
    const title = ctx.workspace.querySelector('#seo-detect-title');
    if (title) { title.setAttribute('tabindex', '-1'); title.focus(); }
    return;
  }
  if (action === 'seo-save-root') {
    button.disabled = true;
    const body = { webRoot: S.detect.webRoot };
    S.data.site = { ...site(), ...(await api(P('/site'), 'PUT', body)) };
    button.closest('.seo-warnbox')?.remove();
    notify('Корень сайта сохранён.');
    return;
  }
  if (action === 'seo-target-pick') {
    const c = S.detect?.candidates?.[Number(id)];
    if (!c) return;
    S.targetDraft = { type: c.type, settings: { ...(c.settings || {}) } };
    repaintTarget();
    const form = ctx.workspace.querySelector('[data-seo-form="target"]');
    form?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    form?.querySelector('input[name="type"]:checked')?.focus({ preventScroll: true });
    notify('Цель подставлена в форму. Проверьте поля и нажмите «Сохранить цель».');
    return;
  }
  if (action === 'seo-target-check') {
    // «Проверить связь» проверяет то, что введено: несохранённые изменения формы сначала сохраняются.
    const form = ctx.workspace.querySelector('[data-seo-form="target"]');
    const saved = site().target || {};
    if (form) {
      const body = targetFormBody(form);
      if (body.type && (body.type !== saved.type || !sameSettings(body.settings, saved.settings) || body.secret)) {
        try {
          S.data.site = { ...site(), target: await api(P('/target'), 'PUT', body) };
          S.targetDraft = null;
          notify('Изменения цели сохранены, проверяем связь…');
        } catch (error) { notify(error.message); return; }
      }
    }
    button.disabled = true;
    try {
      const res = await api(P('/target/check'), 'POST', {});
      S.data.site = { ...site(), target: res };
      S.targetNote = res.note || '';
      notify(res.status === 'connected' ? 'Связь с сайтом работает.' : res.status === 'warning' ? 'Связь есть, но цель, похоже, выбрана неверно — см. предупреждение.' : 'Проверка не прошла.');
    } finally { button.disabled = false; }
    repaintTarget('[data-action="seo-target-check"]');
    return;
  }
  if (action === 'seo-target-clear') {
    const ok = await confirmDialog({ title: 'Сбросить цель публикации?', body: '<p>Статьи перестанут уходить на сайт и будут сохраняться в кабинете как тестовые, пока вы не выберете цель снова.</p>', confirm: 'Сбросить', danger: true });
    if (!ok) return;
    const res = await api(P('/target'), 'PUT', { type: '', settings: {}, secret: null });
    S.data.site = { ...site(), target: res };
    S.targetDraft = null; S.targetNote = '';
    repaintTarget();
    notify('Цель сброшена: публикации будут тестовыми.');
    return;
  }
  if (action === 'seo-ai-check') {
    const form = button.closest('form');
    const typed = String(form.elements.apiKey?.value || '').trim();
    button.disabled = true; button.setAttribute('aria-busy', 'true');
    const box = form.querySelector('[data-ai-check]');
    if (box) box.innerHTML = '<p class="hint" role="status">Проверяем ключ…</p>';
    try { S.aiCheck = await api('/settings/ai/check', 'POST', typed ? { apiKey: typed } : {}); } catch (error) { S.aiCheck = { ok: false, error: error.message }; }
    button.disabled = false; button.removeAttribute('aria-busy');
    if (box) box.innerHTML = (new DOMParser().parseFromString(aiMarkup(), 'text/html').querySelector('[data-ai-check]')?.innerHTML) || '';
    return;
  }
  if (action === 'seo-ai-delkey') {
    const ok = await confirmDialog({ title: 'Удалить ключ API?', body: '<p>Без ключа тексты и картинки будет делать демо-генератор (или ключ из переменной окружения, если он задан).</p>', confirm: 'Удалить ключ', danger: true });
    if (!ok) return;
    S.ai = await api('/settings/ai', 'PUT', { apiKey: null });
    void ctx.refreshAi?.();
    S.aiCheck = null;
    paint('seo-ai', ctx.state.key, aiMarkup(), 'h1');
    notify('Ключ удалён.');
    return;
  }
  if (action === 'seo-check-site') {
    button.disabled = true;
    try {
      const a = normArticle(await api(`/seo/articles/${id}/check-site`, 'POST', {}));
      S.articles = S.articles.map((x) => (x.id === a.id ? a : x));
      notify(a.siteExists === false ? 'Записи на сайте нет — её удалили. При повторной публикации она создастся заново.' : a.siteChanged ? 'Текст на сайте отличается от версии сервиса.' : 'Текст на сайте совпадает с версией сервиса.');
    } finally { button.disabled = false; }
    paint('seo-published', ctx.state.key, publishedMarkup());
    ctx.workspace.querySelector(`[data-action="seo-check-site"][data-id="${CSS.escape(id)}"]`)?.focus();
    return;
  }
  if (action === 'seo-new-slug') {
    const a = S.articles.find((x) => x.id === id);
    const ok = await confirmDialog({ title: 'Опубликовать с другим адресом?', body: `<p>Адрес «${safe(a?.slug || '')}» на сайте занят записью, созданной не сервисом. Статья выйдет с адресом «${safe(a?.slug || '')}-2» (или следующим свободным).</p>`, confirm: 'Опубликовать' });
    if (!ok) return;
    await api(`/seo/articles/${id}/approve`, 'POST', { when: 'now', newSlug: true });
    S.watch.add(id);
    notify('Публикуем с новым адресом… Результат появится здесь.');
    return reload();
  }
  if (action === 'seo-overwrite' || action === 'seo-republish') {
    const a = S.articles.find((x) => x.id === id);
    const force = action === 'seo-overwrite';
    const ok = await confirmDialog({
      title: force ? 'Перезаписать правки на сайте?' : 'Обновить статью на сайте?', danger: force, confirm: force ? 'Перезаписать' : 'Обновить на сайте',
      body: force ? `<p>«${safe(a?.title || '')}» правили на сайте после публикации. Версия сервиса заменит текст на сайте — правки редактора пропадут.</p><p class="hint">Если правки нужны, нажмите «Отмена», перенесите их в статью кнопкой «Править» в этом списке и только потом перезаписывайте.</p>` : `<p>«${safe(a?.title || '')}» уйдёт на сайт заново и обновит ту же запись, без дубля.</p>`,
    });
    if (!ok) return;
    if (a?.status === 'failed') await api(`/seo/articles/${id}/approve`, 'POST', { when: 'now', force: true });
    else await api(`/seo/articles/${id}/republish`, 'POST', { force });
    S.watch.add(id);
    notify('Отправляем на сайт… Результат появится здесь.');
    return reload();
  }
  if (action === 'seo-ai-tab') {
    S.aiTab = id;
    if (id === 'usage') await loadUsage();
    paint('seo-ai', ctx.state.key, aiMarkup());
    ctx.workspace.querySelector(`[data-action="seo-ai-tab"][data-id="${id}"]`)?.focus();
    return;
  }
  if (action === 'seo-eyedrop') {
    try {
      const { sRGBHex } = await new window.EyeDropper().open();
      const box = button.closest('.seo-swatch');
      box.querySelector('[data-hex]').value = sRGBHex;
      box.querySelector('[data-swatch]').value = sRGBHex;
    } catch {}
    return;
  }
  if (action === 'seo-palette-reset') {
    S.data.site = { ...site(), ...(await api(P('/site'), 'PUT', { palette: null })) };
    notify('Палитра — по умолчанию.');
    return void paint('seo-settings', ctx.state.key, settingsMarkup());
  }
  if (action === 'seo-tv-projects') {
    const form = button.closest('form');
    button.disabled = true;
    try {
      const body = { userId: String(form.elements.userId?.value || '').trim() };
      const secret = String(form.elements.secret?.value || '').trim();
      if (secret) body.secret = secret;
      S.tvProjects = await api(P('/connections/topvisor/projects'), 'POST', body);
    } catch (error) { S.tvProjects = { error: error.message }; }
    const box = form.querySelector('[data-tv-picker]');
    if (box) box.innerHTML = topvisorPicker({ projectId: form.elements.projectId?.value, regionIndexes: form.elements.regionIndexes?.value });
    box?.querySelector('select, button')?.focus();
    return;
  }
  if (action === 'seo-conn-check') {
    const form = button.closest('form');
    button.disabled = true;
    hideError(form);
    try {
      const c = await api(P(`/connections/${id}/check`), 'POST', {});
      replaceConn(c);
      const fresh = ctx.workspace.querySelector(`[data-seo-form="conn"][data-kind="${id}"]`);
      if (c.status === 'connected') notify(`${kindName[id]}: подключение работает.`);
      else if (c.status === 'error') notify(`${kindName[id]}: проверка не прошла.`);
      else notify(human(c.note) || `${kindName[id]}: проверка не выполнялась.`);
      fresh?.querySelector('[data-action="seo-conn-check"]')?.focus();
      if (id === 'ssh') repaintSshTools();
    } catch (error) { showErr(form, error.message); button.disabled = false; }
    return;
  }
  if (action === 'seo-conn-delete') {
    const ok = await confirmDialog({ title: `Отключить «${kindName[id]}»?`, body: '<p>Сохранённые доступы будут удалены из кабинета. Данные этого источника перестанут обновляться.</p>', confirm: 'Отключить', danger: true });
    if (!ok) return;
    await api(P(`/connections/${id}`), 'DELETE');
    S.data.connections = (S.data.connections || []).map((c) => (c.kind === id ? { kind: id, status: 'off', settings: {}, hasSecret: false } : c));
    repaintConn(id);
    if (id === 'ssh') { S.ssh = { path: site().webRoot || '/', entries: null, file: null, output: null }; repaintSshTools(); }
    notify(`${kindName[id]}: отключено.`);
    return;
  }
  if (action === 'seo-ssh-open') return sshOpen(joinPath(S.ssh.path, id));
  if (action === 'seo-ssh-up') {
    if (S.ssh.file) { const dir = parentPath(S.ssh.file.path); S.ssh.file = null; return sshOpen(dir); }
    return sshOpen(parentPath(S.ssh.path));
  }
}

function replaceConn(c) {
  if (!c?.kind) return;
  S.data.connections = [...(S.data.connections || []).filter((x) => x.kind !== c.kind), c];
  repaintConn(c.kind);
}
function repaintConn(kind) {
  const form = ctx.workspace.querySelector(`[data-seo-form="conn"][data-kind="${kind}"]`);
  if (form) form.outerHTML = connCard(KINDS.find((k) => k.kind === kind));
}
function repaintSshTools() {
  const title = [...ctx.workspace.querySelectorAll('.seo-section')].find((h) => h.textContent === 'Инструменты SSH');
  if (!title) return;
  while (title.nextSibling) title.nextSibling.remove();
  title.insertAdjacentHTML('afterend', sshTools());
}
function showErr(form, message) { const el = form?.querySelector('[data-error]'); if (el) { el.textContent = message; el.hidden = false; } }
function hideError(form) { const el = form?.querySelector('[data-error]'); if (el) el.hidden = true; }

async function onSubmit(event) {
  const form = event.target;
  if (!form.matches?.('[data-seo-form]')) return;
  event.preventDefault();
  const type = form.dataset.seoForm;
  const values = new FormData(form);
  if (type === 'confirm') {
    const resolve = confirmResolve;
    confirmResolve = null;
    ctx.dialog.close();
    resolve?.(values);
    return;
  }
  const submit = event.submitter || form.querySelector('[type="submit"]');
  if (submit?.disabled) return;
  hideError(form);
  if (submit) submit.disabled = true;
  try {
    if (type === 'schedule' || type === 'site') {
      const st = site();
      const body = {};
      if (type === 'site') {
        Object.assign(body, { domain: values.get('domain').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''), articlesPath: normalizePath(values.get('articlesPath')), cms: values.get('cms'), webRoot: values.get('webRoot').trim(), guidelines: String(values.get('guidelines') || '').trim() });
      } else {
        const days = values.getAll('publishDays').map(Number);
        if (!days.length) throw new Error('Выберите хотя бы один день.');
        Object.assign(body, { mode: values.get('mode'), perWeek: Number(values.get('perWeek')), publishDays: days, publishTime: values.get('publishTime') });
        if (body.mode === 'auto' && st.mode !== 'auto') {
          if (submit) submit.disabled = false;
          const t = await publishTarget();
          const ok = await confirmDialog({
            title: 'Публиковать без проверки?',
            body: `<p>В режиме «Полностью автоматически» статьи генерируются и выходят по расписанию без вашего утверждения — до ${plural(body.perWeek, 'статьи', 'статей', 'статей')} в неделю.</p>
              <ul class="seo-list">${S.data.generator === 'zai' ? '<li>Генерация текста и картинок платная: расходуется баланс Z.AI.</li>' : '<li>Ключ Z.AI не задан: статьи будут шаблонными.</li>'}${st.enabled ? '' : '<li>Автопостинг сейчас выключен — режим начнёт работать, когда вы его включите.</li>'}</ul>${targetMarkup(t)}`,
            confirm: 'Включить авто-режим',
          });
          if (!ok) return;
        }
      }
      const saved = await api(P('/site'), 'PUT', body);
      S.data.site = saved;
      await loadProject().catch(() => {});
      notify(type === 'site' ? 'Настройки сайта сохранены.' : body.mode === 'auto' ? 'Сохранено. Статьи будут выходить без проверки.' : 'Расписание сохранено.');
      if (type === 'site') return void reload();
      repaintPublication();
      ctx.workspace.querySelector('[data-seo-form="schedule"] [type="submit"]')?.focus();
    }
    if (type === 'conn') {
      const kind = form.dataset.kind;
      const def = KINDS.find((k) => k.kind === kind);
      const list = kind === 'ssh' ? [...def.fields(''), ...(site().target?.type ? [] : CMS_FIELDS[site().cms] || [])] : def.fields('');
      const settings = { ...(kind === 'ssh' ? conn('ssh')?.settings || {} : {}) };
      for (const [f, , t] of list) { const v = String(values.get(f) || '').trim(); if (v) settings[f] = t === 'number' ? Number(v) : v; else delete settings[f]; }
      let secret = '';
      if (kind === 'ssh') {
        settings.authType = values.get('authType');
        secret = String(values.get(settings.authType === 'key' ? 'secretKey' : 'secretPassword') || '');
      } else secret = String(values.get('secret') || '');
      const body = { settings };
      if (secret.trim()) body.secret = kind === 'ssh' && settings.authType === 'key' ? `${secret.trim()}\n` : secret.trim();
      const c = await api(P(`/connections/${kind}`), 'PUT', body);
      replaceConn(c);
      notify(`${def.name}: сохранено. Нажмите «Проверить».`);
      ctx.workspace.querySelector(`[data-seo-form="conn"][data-kind="${kind}"] [data-action="seo-conn-check"]`)?.focus();
      if (kind === 'ssh') repaintSshTools();
    }
    if (type === 'plan') {
      const ids = values.getAll('clusterIds');
      const body = ids.length ? { clusterIds: ids.slice(0, 10) } : { count: Math.min(10, Math.max(1, Number(values.get('count')) || 3)) };
      const list = await api(P('/plan'), 'POST', body);
      ctx.dialog.close();
      const count = Array.isArray(list) ? list.length : ids.length || body.count;
      notify(`Готовим ${plural(count, 'статью', 'статьи', 'статей')}. Они появятся в очереди.`);
      delete S.tabRows.clusters; delete S.tabRows.positions;
      if (ctx.state.view === 'seo-review') reload(); else ctx.navigate('seo-review');
    }
    if (type === 'feedback') {
      const text = String(values.get('text') || '').trim();
      if (!text) throw new Error('Опишите идею или ошибку.');
      const made = await api('/seo/feedback', 'POST', { kind: values.get('kind'), text, projectId: pid() || null, view: ctx.state.view });
      ctx.dialog.close();
      notify('Спасибо! Сохранено во вкладке «Улучшения сервиса».');
      if (ctx.state.view === 'seo-feedback') { S.feedback = [made, ...(S.feedback || [])]; paint('seo-feedback', ctx.state.key, feedbackMarkup()); }
      return;
    }
    if (type === 'usage') {
      S.usageFilter = { from: values.get('from') || '', to: values.get('to') || '', projectId: values.get('projectId') || '' };
      await loadUsage();
      return void paint('seo-ai', ctx.state.key, aiMarkup());
    }
    if (type === 'palette') {
      S.data.site = { ...site(), ...(await api(P('/site'), 'PUT', { palette: paletteValue(form) })) };
      notify('Палитра сохранена: новые картинки и заглушки будут в этих цветах.');
      return void paint('seo-settings', ctx.state.key, settingsMarkup());
    }
    if (type === 'images') {
      const a = S.article;
      const lines = (name) => String(values.get(name) || '').split('\n').map((x) => x.trim()).filter(Boolean);
      const body = { target: 'images', imageEdits: { add: lines('add'), remove: lines('remove'), change: lines('change') } };
      body.palette = values.get('ownPalette') === 'on' ? paletteValue(form.querySelector('[data-own-palette-box]')) : null;
      const prompts = {};
      if (String(values.get('promptCover') || '').trim() !== (a.imagePrompts?.cover || '').trim()) prompts.cover = values.get('promptCover');
      if (String(values.get('promptHero') || '').trim() !== (a.imagePrompts?.hero || '').trim()) prompts.hero = values.get('promptHero');
      if (Object.keys(prompts).length) body.prompts = prompts;
      const roles = values.get('roles');
      if (roles === 'cover' || roles === 'hero') body.roles = [roles];
      await api(`/seo/articles/${a.id}/regenerate`, 'POST', body);
      if (a.status === 'published') {
        ctx.dialog.close();
        S.pubImages = null;
        notify('Перегенерируем картинки. На сайте пока старые — после генерации нажмите «Догрузить картинки на сайт».');
      } else notify('Перегенерируем картинки, текст не меняется.');
      return void reload();
    }
    if (type === 'refine') {
      const note = String(values.get('note') || '').trim();
      if (!note) throw new Error('Напишите, что поправить.');
      if (S.scope === 'one') {
        await api(`/seo/articles/${S.article.id}/regenerate`, 'POST', { target: S.target, note });
        notify('Перегенерируем статью с учётом уточнения.');
      } else {
        const remember = values.get('remember') === 'on';
        const res = await api(P('/refine'), 'POST', { target: S.target, note, remember });
        notify(`Перегенерируем ${plural(res?.count ?? 0, 'статью', 'статьи', 'статей')}.${remember ? ' Требование сохранено для будущих статей.' : ''}`);
      }
      S.note = '';
      return void reload();
    }
    if (type === 'edit') {
      const body = { title: values.get('title').trim(), metaTitle: values.get('metaTitle').trim(), metaDescription: values.get('metaDescription').trim(), html: values.get('html') };
      await api(`/seo/articles/${form.dataset.id}`, 'PUT', body);
      ctx.dialog.close();
      if (S.pubEditing === form.dataset.id) { S.pubEditing = null; notify('Статья сохранена в кабинете. Нажмите «Обновить на сайте», чтобы отправить правки.'); return reload(); }
      S.article = normArticle(await api(`/seo/articles/${form.dataset.id}`));
      const listed = S.articles.find((x) => x.id === S.article.id);
      if (listed) Object.assign(listed, { title: S.article.title, revision: S.article.revision, updatedAt: S.article.updatedAt });
      const prev = ctx.workspace.querySelector('#seo-preview');
      if (prev) prev.dataset.key = '';
      refreshReviewParts();
      ctx.workspace.querySelector('[data-action="seo-edit"]')?.focus();
      notify(S.article.imagesStale ? 'Сохранено. Картинки со старым заголовком — их можно обновить.' : 'Изменения сохранены.');
    }
    if (type === 'target') {
      const res = await api(P('/target'), 'PUT', targetFormBody(form));
      S.data.site = { ...site(), target: res };
      S.targetDraft = null; S.targetNote = '';
      notify('Цель публикации сохранена. Нажмите «Проверить связь».');
      repaintTarget('[data-action="seo-target-check"]');
      const stepper = ctx.workspace.querySelector('.wizard');
      if (stepper) stepper.outerHTML = new DOMParser().parseFromString(settingsMarkup(), 'text/html').querySelector('.wizard').outerHTML;
    }
    if (type === 'ai') {
      const body = {
        baseUrlPreset: values.get('baseUrlPreset'), textModel: String(values.get('textModel') || '').trim(), reasoningEffort: values.get('reasoningEffort'), maxTokens: Number(values.get('maxTokens')),
        images: { enabled: values.get('imagesEnabled') === 'on', model: String(values.get('imageModel') || '').trim(), monthlyLimit: Number(values.get('monthlyLimit')) },
        tokenPackage: values.get('tokenPackage') ? Number(values.get('tokenPackage')) : null, periodStart: values.get('periodStart') || null,
      };
      if (body.baseUrlPreset === 'custom') body.baseUrl = String(values.get('baseUrl') || '').trim();
      if (!(body.maxTokens >= 1024 && body.maxTokens <= 131072)) throw new Error('Лимит ответа — от 1024 до 131072 токенов.');
      if (!(body.images.monthlyLimit >= 0 && body.images.monthlyLimit <= 1000)) throw new Error('Лимит картинок — от 0 до 1000 в месяц.');
      const key = String(values.get('apiKey') || '').trim();
      if (key) body.apiKey = key;
      S.ai = await api('/settings/ai', 'PUT', body);
      void ctx.refreshAi?.();
      paint('seo-ai', ctx.state.key, aiMarkup());
      ctx.workspace.querySelector('[data-seo-form="ai"] [type="submit"]')?.focus();
      notify('Настройки ИИ сохранены.');
    }
    if (type === 'path') return void sshOpen(String(values.get('path') || '/').trim() || '/');
    if (type === 'file') {
      if (submit) submit.disabled = false;
      const ok = await confirmDialog({ title: 'Сохранить файл на сервере?', body: `<p><code>${safe(S.ssh.file.path)}</code></p><p>Перед записью сервис сделает резервную копию.</p>`, confirm: 'Сохранить файл' });
      if (!ok) return;
      const content = values.get('content');
      const res = await api(P('/ssh/files'), 'PUT', { path: S.ssh.file.path, content });
      S.ssh.file.content = content;
      notify(res?.backup ? `Файл сохранён. Копия: ${res.backup}` : 'Файл сохранён.');
    }
    if (type === 'exec') {
      const command = String(values.get('command') || '').trim();
      S.ssh.command = command;
      if (submit) submit.disabled = false;
      const host = conn('ssh')?.settings?.host || domain();
      const ok = await confirmDialog({ title: 'Выполнить команду?', danger: true, confirm: 'Выполнить', body: `<p>Команда выполнится на сервере <strong>${safe(host)}</strong> с правами пользователя SSH. Отменить её результат нельзя.</p><pre class="seo-pre">${safe(command)}</pre>` });
      if (!ok) return;
      const out = await api(P('/ssh/exec'), 'POST', { command });
      S.ssh.output = out;
      const panel = ctx.workspace.querySelector('#seo-exec-title')?.closest('section');
      if (panel) { panel.outerHTML = execPanel(); ctx.workspace.querySelector('.seo-exec-out .seo-pre')?.focus(); }
    }
  } catch (error) {
    if (form.isConnected) showErr(form, error.message); else notify(error.message);
  } finally {
    if (submit?.isConnected) submit.disabled = false;
  }
}
const normalizePath = (p) => `/${String(p || '').trim().replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');

function onInput(event) {
  const t = event.target;
  if (t.name === 'note' && t.closest('[data-seo-form="refine"]')) S.note = t.value;
}
async function onChange(event) {
  const t = event.target;
  if (t.matches?.('[data-seo-feedback-status]')) {
    try {
      const updated = await api(`/seo/feedback/${t.dataset.id}`, 'PUT', { status: t.value });
      S.feedback = S.feedback.map((f) => (f.id === updated.id ? updated : f));
      notify('Статус сохранён.');
    } catch (error) { notify(error.message); }
    return;
  }
  if (t.matches?.('[data-seo-upload]')) {
    const file = t.files?.[0];
    if (!file) return;
    const { seoUpload: role, id } = t.dataset;
    try { await api(`/seo/articles/${id}/images/${role}`, 'POST', file); } catch (error) { t.value = ''; return notify(error.message); }
    const article = normArticle(await api(`/seo/articles/${id}`));
    notify(article.status === 'published' && article.publishMode !== 'dry-run' ? 'Картинка сохранена в кабинете. Чтобы она появилась на сайте, нажмите «Догрузить картинки на сайт».' : 'Картинка сохранена.');
    if (S.pubImages === id && ctx.dialog.open) { S.article = article; return pubImagesDialog(); }
    if (ctx.dialog.open) ctx.dialog.close();
    return reload();
  }
  if (t.matches?.('[data-seo-enabled]')) {
    try { await toggleEnabled(t); } catch (error) { notify(error.message); }
    return;
  }
  if (t.matches?.('[data-seo-links]')) {
    S.linksUrl = t.value;
    const key = ctx.state.key;
    try { S.tabRows.links.links = await api(P(`/links?url=${encodeURIComponent(S.linksUrl)}`)); } catch (error) { S.tabRows.links = { error }; }
    if (key !== ctx.state.key) return;
    const tp = ctx.workspace.querySelector('#seo-tabpanel');
    if (tp) { tp.innerHTML = tabContent(); tp.querySelector('[data-seo-links]')?.focus(); }
  }
  if (t.closest?.('[data-seo-form="schedule"]') && (t.name === 'perWeek' || t.name === 'publishDays')) updatePerWeekWarn(t.closest('form'));
  if (t.matches?.('[data-swatch]')) { const hex = t.parentElement.querySelector('[data-hex]'); if (hex) hex.value = t.value; }
  if (t.matches?.('[data-hex]') && HEX.test(t.value.trim())) { const swatch = t.parentElement.querySelector('[data-swatch]'); if (swatch) swatch.value = t.value.trim().toLowerCase(); }
  if (t.matches?.('[data-own-palette]')) t.closest('form').querySelector('[data-own-palette-box]').hidden = !t.checked;
  if (t.matches?.('[data-tv-project]')) {
    const form = t.closest('form');
    form.elements.projectId.value = t.value;
    form.elements.regionIndexes.value = '';
    form.querySelector('[data-tv-picker]').innerHTML = topvisorPicker({ projectId: t.value, regionIndexes: '' });
    form.querySelector('[data-tv-project]')?.focus();
  }
  if (t.matches?.('[data-tv-region]')) {
    const form = t.closest('form');
    form.elements.regionIndexes.value = [...form.querySelectorAll('[data-tv-region]:checked')].map((box) => box.value).join(',');
  }
  if (t.matches?.('[data-target-type]')) {
    S.targetDraft = { type: t.value, settings: t.value === S.data?.site?.target?.type ? { ...(S.data.site.target.settings || {}) } : {} };
    const box = t.closest('form').querySelector('[data-target-fields]');
    if (box) box.innerHTML = targetFields(S.targetDraft);
    t.closest('form').querySelector('[type="submit"]').disabled = false;
    const plugin = ctx.workspace.querySelector('.seo-plugin');
    const html = extraCard(t.value);
    if (plugin) plugin.remove();
    if (html) t.closest('form').insertAdjacentHTML('afterend', html);
  }
  if (t.matches?.('[data-target-transport]')) {
    if (S.targetDraft) S.targetDraft.settings = { ...(S.targetDraft.settings || {}), transport: t.value };
    t.closest('form').querySelectorAll('[data-when]').forEach((el) => {
      if (!el.dataset.when) return;
      const show = fieldVisible(el.dataset.when, { transport: t.value });
      el.hidden = !show;
      const input = el.querySelector('input');
      const req = (TARGET_FIELDS[S.targetDraft?.type] || []).find(([f]) => f === input?.name)?.[4];
      if (input && req) input.required = show;
    });
  }
  if (t.matches?.('[data-ai-preset]')) {
    const custom = t.closest('form').querySelector('[data-ai-custom]');
    if (custom) custom.hidden = t.value !== 'custom';
  }
  if (t.matches?.('[data-seo-auth]')) {
    t.closest('form').querySelectorAll('[data-auth]').forEach((el) => { el.hidden = el.dataset.auth !== t.value; });
  }
}
function onKeydown(event) {
  const tab = event.target.closest?.('[role="tab"]');
  if (!tab || !tab.dataset.action?.startsWith('seo-')) return;
  const list = [...tab.parentElement.querySelectorAll('[role="tab"]')];
  const i = list.indexOf(tab);
  const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: list.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  list[(next + list.length) % list.length].click();
}

export async function refreshCount() {
  if (!pid()) return;
  try { const p = await api(P()); updateCount(p?.counts); } catch { /* модуль недоступен — счётчик просто не показываем */ }
}

export function init(context) {
  ctx = context;
  document.addEventListener('submit', onSubmit);
  document.addEventListener('change', onChange);
  document.addEventListener('input', onInput);
  document.addEventListener('keydown', onKeydown);
  setInterval(() => { if (!document.hidden && !ctx.state.view.startsWith('seo-')) refreshCount(); }, 60_000);
  // Плавающая кнопка «Идея или ошибка» — на всех экранах кабинета.
  if (!document.querySelector('.seo-fab')) document.body.insertAdjacentHTML('beforeend', `<button type="button" class="seo-fab" data-action="seo-feedback-new" aria-haspopup="dialog">${icon('spark')}<span>Идея или ошибка</span></button>`);
}

export function projectChanged() {
  stopPoll();
  Object.assign(S, { step: '', detect: null, targetDraft: null, targetNote: '', data: null, tabRows: {}, linksUrl: '', articles: [], current: '', article: null, note: '', ssh: { path: '', entries: null, file: null, output: null } });
  S.watch.clear();
  setArticleParam('');
  refreshCount();
}
