const $ = (selector, root = document) => root.querySelector(selector);
const workspace = $('#workspace');
const dialog = $('#dialog');
const labels = { telegram: 'Telegram', vk: 'ВКонтакте', instagram: 'Instagram', dzen: 'Дзен', article: 'Статья для сайта' };

document.addEventListener('input', event => {
  const selected=event.target;
  if (!selected.matches('input[name="channel"]:checked') || !selected.form) return;
  for (const option of selected.form.querySelectorAll('input[name="channel"]')) {
    if ((selected.value === 'article') !== (option.value === 'article')) option.checked=false;
  }
}, true);
const socialOptions = {
  telegram: { title: 'Telegram', target: 'Канал', placeholder: '@channel или -100…', secret: 'Токен бота', help: 'Добавьте бота администратором канала с правом публиковать сообщения.' },
  vk: { title: 'ВКонтакте', target: 'Числовой ID сообщества', placeholder: '123456789', secret: 'Ключ пользователя', help: 'Нужен ключ пользователя с правом публикации на стене этого сообщества.' },
  instagram: { title: 'Instagram', target: 'Числовой ID аккаунта Instagram', placeholder: '178…', secret: 'Токен Instagram Login', help: 'Укажите ID профессионального аккаунта и токен Meta с правом публикации.' },
  dzen: { title: 'Дзен', target: 'Публичный Telegram-канал для Дзена', placeholder: '@channel_for_dzen', secret: 'Токен вашего бота-публикатора', help: 'Свяжите отдельный публичный канал с Дзеном через Синхробот. Дайте своему боту право публиковать в этом канале.' },
  notifications: { title: 'Уведомления в Telegram', target: 'Числовой ID чата', placeholder: '123456789', secret: 'Токен бота', help: 'Откройте чат с ботом и нажмите «Старт», если хотите получать уведомления в личных сообщениях.' },
};
const publicationLabels = { queued: 'Автоотправка запланирована', processing: 'Instagram обрабатывает фото', sending: 'Отправляется', forwarded: 'Передано в Telegram для Дзена', published: 'Опубликован', failed: 'Ошибка отправки', uncertain: 'Проверьте площадку' };
const statusLabels = { planning: 'Подбор тем', draft: 'Черновик', queued: 'В очереди', running: 'Генерация', ready: 'Готово', failed: 'Приостановлен' };
const busyStatuses = new Set(['planning', 'queued', 'running']);
const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
const defaultTimeZone = 'Europe/Moscow';
const timeZoneNames = new Map([
  ['Europe/Moscow', 'Москва'], ['Asia/Yekaterinburg', 'Екатеринбург'],
  ['Europe/Kaliningrad', 'Калининград'], ['Europe/Samara', 'Самара'],
  ['Asia/Omsk', 'Омск'], ['Asia/Novosibirsk', 'Новосибирск'],
  ['Asia/Krasnoyarsk', 'Красноярск'], ['Asia/Irkutsk', 'Иркутск'],
  ['Asia/Yakutsk', 'Якутск'], ['Asia/Vladivostok', 'Владивосток'],
  ['Asia/Magadan', 'Магадан'], ['Asia/Kamchatka', 'Камчатка'],
  ['Asia/Almaty', 'Алматы'], ['Europe/Minsk', 'Минск'],
  ['Asia/Dubai', 'Дубай'], ['Europe/Berlin', 'Берлин'],
  ['Europe/London', 'Лондон'], ['America/New_York', 'Нью-Йорк'], ['UTC', 'UTC'],
]);
const calendarMonthFormat = new Intl.DateTimeFormat('ru', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const calendarDayFormat = new Intl.DateTimeFormat('ru', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const planWeekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const planPreviews = new WeakMap();
const originalEditorTexts = new WeakMap();
const clientPortal = location.pathname === '/client/';
const apiBase = clientPortal ? '/client/api' : '/api';
const projectPreference = clientPortal ? 'irinochi-client-project' : 'irinochi-project';
const state = { clients: [], projects: [], materials: [], projectId: '', view: 'new', batch: null, batches: [], drafts: new Map(), plans: new Map(), calendarMonth: '', key: 0 };
let toastTimer;
let polling = false;
let connectionSettings;
// Модуль «Статьи для сайта» (seo.js). Если файла нет, кабинет работает без него.
const seo = clientPortal ? null : await import('./seo.js').catch(() => null);
const isSeoView = (view) => Boolean(seo?.views[view]);

const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const currentProject = () => state.projects.find((project) => project.id === state.projectId);
const projectZone = () => currentProject()?.time_zone || defaultTimeZone;
const timeZoneLabel = (timeZone) => timeZoneNames.get(timeZone) || timeZone.replaceAll('_', ' ');
const number = (count) => String(count).padStart(2, '0');

async function api(path, method = 'GET', data) {
  const options = { method };
  if (data instanceof File) {
    options.headers = { 'Content-Type': data.type };
    options.body = data;
  } else if (data !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch(`${apiBase}${path}`, options).catch(() => { throw new Error('Связь с кабинетом прервалась. Проверьте, запущен ли он, и повторите попытку.'); });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (clientPortal && response.status === 401) location.replace('/client/');
    const retry = result.retryAt ? ` Повторите после ${dateFormat.format(new Date(result.retryAt))}.` : '';
    throw new Error((result.error || 'Не удалось выполнить запрос.') + retry);
  }
  return result;
}

function notify(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

function showError(form, error) {
  const target = $('[data-error]', form);
  target.textContent = error.message || error;
  target.hidden = false;
}

function clearError(form) {
  $('[data-error]', form).hidden = true;
}

function optionDraft() {
  if (!state.drafts.has(state.projectId)) state.drafts.set(state.projectId, { brief: '', topics: '', count: '10', channels: ['telegram', 'vk'], open: false });
  return state.drafts.get(state.projectId);
}

function side() {
  $('[data-action="tariff"]').hidden = !currentProject();
  $('#projects').innerHTML = state.projects.map((project) => `<button type="button" class="project-item" data-action="select-project" data-id="${project.id}" aria-pressed="${project.id === state.projectId}" title="${safe(project.name)}"><span class="project-initial" aria-hidden="true">${safe(project.name[0].toLocaleUpperCase('ru'))}</span><span>${safe(project.name)}</span></button>`).join('');
  for (const button of document.querySelectorAll('.nav-item')) {
    const selected = button.dataset.action === (state.view === 'batch' ? 'history' : state.view);
    button.classList.toggle('selected', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  const heading = { new: 'Новый пакет', materials: 'Материалы', history: 'История пакетов', calendar: 'Календарь', clients: 'Клиенты', ...seo?.views, batch: state.batch?.status === 'draft' ? 'План публикаций' : 'Публикации' }[state.view];
  const section = state.view === 'clients' ? 'Студия' : currentProject()?.name || 'Студия';
  $('#breadcrumbs').innerHTML = `${safe(section)}<b aria-hidden="true">/</b><span>${heading}</span>`;
}

function summaryCard(project) {
  let site = '';
  if (project.link) site = `<a class="context-link" href="${safe(project.link)}" target="_blank" rel="noopener noreferrer">${icon('globe')} Сайт проекта</a>`;
  const rows = [['Аудитория', project.audience], ['Стиль', project.tone], ['Услуги и факты', project.facts]];
  return `<aside class="panel context" aria-label="Контекст проекта">
    <div class="context-head"><h2>Память проекта</h2><button type="button" class="icon-button" data-action="edit-project" title="Изменить проект" aria-label="Изменить проект">${icon('pencil')}</button></div>
    <p class="project-name">${safe(project.name)}</p>${project.city ? `<p class="city">${safe(project.city)}</p>` : ''}
    <dl>${rows.map(([name, value]) => `<div><dt>${name}</dt><dd>${safe(value || 'Не заполнено')}</dd></div>`).join('')}</dl>${site}
    <button type="button" class="btn small context-connect" data-action="connections">Соцсети и уведомления</button>
  </aside>`;
}

function listMarkup(items) {
  if (!items.length) return `<div class="panel empty">${icon('history')} <p>У проекта пока нет пакетов.</p></div>`;
  return `<div class="panel list">${items.map((batch) => `<button type="button" data-action="batch" data-id="${batch.id}" class="batch-row">
    <span><span class="batch-name">${safe(batch.brief.replace(/\s+/g, ' ') || 'Пакет из готовых тем')}</span><span class="batch-info">${dateFormat.format(new Date(batch.created_at))} · ${batch.completed}/${batch.total} постов${batch.mode === 'demo' ? ' · Демо' : ''}</span></span>
    <span class="status ${batch.status}">${batch.retryAt ? 'Ожидает квоту' : statusLabels[batch.status]}</span>${icon('arrow')}
  </button>`).join('')}</div>`;
}

function newPage() {
  const draft = optionDraft();
  const placeholder = 'Например, чередовать практические советы и знакомство с услугами.';
  return `<header class="page-head"><div><h1 tabindex="-1">Новый пакет</h1><p class="lede">Выберите статью для сайта или посты для одной или нескольких соцсетей.</p></div></header>
    <div class="composer-grid">
      <section class="panel composer" aria-labelledby="composer-title"><div class="composer-intro"><h2 class="section-title" id="composer-title">Задание на серию</h2></div>
        <form id="plan-form"><div class="form-body">
          <label class="field"><span>О чём написать?</span><textarea class="brief" name="brief" maxlength="1800" placeholder="${safe(placeholder)}">${safe(draft.brief)}</textarea></label>
          <div class="form-row"><label class="field count"><span>Число материалов</span><input name="count" type="number" min="1" max="30" required value="${safe(draft.count)}"></label>
          <fieldset><legend>Формат и площадки</legend><div class="pills">${Object.entries(labels).map(([key, title]) => `<label class="pill"><input type="checkbox" name="channel" value="${key}" ${draft.channels.includes(key) ? 'checked' : ''}>${title}</label>`).join('')}</div></fieldset></div>
          <details class="import" ${draft.open || draft.topics ? 'open' : ''}><summary>Добавить готовые темы</summary><div class="import-body">
            <label class="field"><span>Одна тема на строку</span><textarea rows="3" name="topics" maxlength="6500" placeholder="Вставьте столбец из Excel">${safe(draft.topics)}</textarea></label>
            <div class="import-line"><button type="button" class="btn small" data-action="upload">${icon('upload')} Загрузить CSV</button><span class="hint">Темы должны быть в первом столбце.</span></div>
            <input type="file" id="topic-file" accept=".csv,.txt,text/csv,text/plain" hidden>
          </div></details><p class="error" role="alert" data-error hidden></p>
        </div><div class="form-foot"><p class="hint">${modelAvailable() ? 'Темы можно изменить перед генерацией.' : 'Для этого проекта нужно подключить ИИ.'}</p><button class="btn primary" type="submit" ${modelAvailable() ? '' : 'disabled'}>${icon('spark')} Собрать план</button></div></form>
      </section>${summaryCard(currentProject())}
    </div>
    <section class="section-block" aria-labelledby="recent-title"><div class="section-head"><h2 class="section-title" id="recent-title">Последние пакеты</h2><button class="btn text small" type="button" data-action="history">Вся история ${icon('arrow')}</button></div><div id="batch-list">${listMarkup(state.batches.slice(0, 4))}</div></section>`;
}

function historyPage() {
  return `<header class="page-head"><div><h1 tabindex="-1">История пакетов</h1><p class="lede">Планы и материалы проекта «${safe(currentProject().name)}».</p></div><button type="button" class="btn primary" data-action="new">${icon('plus')} Новый пакет</button></header><div id="batch-list">${listMarkup(state.batches)}</div>`;
}

function planRows(batch) {
  return state.plans.get(batch.id).map((topic, index) => `<li class="topic-row${batch.material ? ' material-topic' : ''}">
    <span class="order" aria-hidden="true">${number(index + 1)}</span>
    <label class="field"><input name="title" data-index="${index}" aria-label="Тема ${index + 1}" ${topic.duplicate ? `aria-describedby="duplicate-${index}"` : ''} value="${safe(topic.title)}" maxlength="180" required>${topic.duplicate ? `<small class="duplicate" id="duplicate-${index}">Похожа на тему «${safe(topic.duplicate)}»</small>` : ''}</label>
    ${batch.material ? '' : `<button type="button" class="icon-button" data-action="remove-topic" data-index="${index}" aria-label="Удалить тему ${index + 1}" title="Удалить тему" ${state.plans.get(batch.id).length === 1 ? 'disabled' : ''}>${icon('close')}</button>`}</li>`).join('');
}

function batchPage() {
  const batch = state.batch;
  const draft = batch.status === 'draft';
  const completed = batch.posts.filter((post) => post.content).length;
  const selected = batch.channels.map((key) => labels[key]).join(' и ');
  const total = batch.posts.length;
  let section;
  if (batch.status === 'planning') {
    section = '<div class="panel generation" role="status"><h2 class="section-title">Qwen подбирает темы</h2><p>Задание сохранено в очереди компьютера студии. Можно закрыть вкладку и вернуться к плану в истории пакетов.</p></div>';
  } else if (draft) {
    if (!state.plans.has(batch.id)) state.plans.set(batch.id, batch.posts.map(({ title, duplicate }) => ({ title, duplicate })));
    const addTopics = `<button type="button" class="btn small" data-action="add-topic" ${state.plans.get(batch.id).length >= 30 ? 'disabled' : ''}>${icon('plus')} Добавить тему</button>`;
    section = `<form class="panel" id="start-form"><div class="results-head"><div><h2 class="section-title">Темы материалов</h2><p class="hint">${batch.material ? 'Пять тем на рабочую неделю. Заголовки можно изменить.' : 'Отредактируйте заголовки и уберите лишнее.'}</p></div>${batch.material ? '' : addTopics}</div><ol class="rows">${planRows(batch)}</ol><div class="results-foot"><p class="hint">Площадки: ${selected}</p><p role="alert" class="error" data-error hidden></p><button type="submit" class="btn primary">${icon('spark')} Сгенерировать ${batch.channels.includes('article') ? 'статьи' : 'посты'}</button></div></form>`;
  } else {
    const pause = batch.provider === 'studio-qwen' && ['queued','running'].includes(batch.status)
      ? '<p class="hint">Задание сохранено. Компьютер студии обработает его, когда будет на связи. Можно закрыть вкладку.</p>' : batch.retryAt ? `<p class="hint">Достигнут лимит Groq. Продолжим автоматически после ${dateFormat.format(new Date(batch.retryAt))}.</p>` : '';
    const status = `<div class="panel generation" role="status"><div class="progress-line"><strong>${batch.retryAt ? 'Ожидает квоту Groq' : statusLabels[batch.status]}</strong><span>Готово ${completed} из ${total}</span></div><progress max="${Math.max(1,total)}" value="${completed}" aria-label="Готовность пакета"></progress>${pause}${batch.error ? `<p class="error">${safe(batch.error)}</p>${canGenerate(batch) ? `<div><button type="button" class="btn small" data-action="retry">Повторить генерацию</button></div>` : ''}` : ''}</div>`;
    const posts = batch.posts.map((post, i) => `<li class="topic-row post-row"><span class="order" aria-hidden="true">${number(i + 1)}</span><div><h3 class="post-title">${safe(post.title)}</h3>${post.duplicate ? `<small class="duplicate">Похожа на тему «${safe(post.duplicate)}»</small>` : ''}</div>
      ${post.content ? `<div class="post-actions">
        <button type="button" class="btn small" data-action="edit-post" data-id="${post.id}">${icon('pencil')} Открыть</button>
        <button type="button" class="btn small" data-action="preview-post" data-id="${post.id}">Предпросмотр</button>
        <button type="button" class="btn small" data-action="schedule-post" data-id="${post.id}" aria-label="Расписание поста «${safe(post.title)}»">${icon('calendar')} Расписание</button>
      </div>` : '<span class="hint">Ожидает</span>'}</li>`).join('');
    section = `${status}<section class="panel"><div class="results-head"><div><h2 class="section-title">Серия публикаций</h2><p class="hint">${selected}</p></div>${batch.status === 'ready' ? `<div class="batch-tools"><button type="button" class="btn" data-action="batch-schedule">${icon('calendar')} Расписание пакета</button><a href="${apiBase}/batches/${batch.id}/export" class="btn">${icon('download')} Скачать Excel</a></div>` : ''}</div><ol class="rows">${posts}</ol></section>`;
  }
  const sourceLink = batch.material?.sourceUrl ? ` <a href="${safe(batch.material.sourceUrl)}" target="_blank" rel="noopener noreferrer">Источник</a>.` : '';
  const notice = batch.material ? `<p class="notice">Материал: ${safe(batch.material.title)}.${sourceLink}</p>` : '';
  return `<button type="button" class="btn text small back" data-action="history">${icon('back')} История пакетов</button><header class="page-head batch-head"><div><h1 tabindex="-1">${draft ? 'План публикаций' : 'Публикации'}</h1>${batch.brief ? `<p class="lede">${safe(batch.brief)}</p>` : ''}</div><div class="stage-steps"><span>${draft ? '<strong>План</strong>' : 'План'}</span><span>${draft ? 'Посты' : '<strong>Посты</strong>'}</span></div></header>${notice}${section}`;
}

function dateInZone(timeZone) {
  const format = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone });
  const fields = Object.fromEntries(format.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function currentMonth(timeZone = projectZone()) {
  return dateInZone(timeZone).slice(0, 7);
}

function zoneNotice(timeZone) {
  return `Часовой пояс проекта · ${timeZoneLabel(timeZone)}`;
}

function calendarPage() {
  const month = state.calendarMonth;
  const title = calendarMonthFormat.format(new Date(`${month}-01T12:00:00Z`));
  return `<header class="page-head"><div><h1 tabindex="-1">Календарь</h1><p class="lede" data-calendar-zone>${safe(zoneNotice(projectZone()))}</p></div><div class="batch-tools"><button type="button" class="btn" data-action="edit-project">Настройки проекта</button><button type="button" class="btn" data-action="connections">Соцсети и уведомления</button></div></header>
    <div class="calendar-toolbar">
      <h2 class="section-title calendar-month">${safe(title)}</h2>
      <div class="calendar-controls">
        <button type="button" class="btn small" data-action="calendar-prev" aria-label="Предыдущий месяц" ${month === '0001-01' ? 'disabled' : ''}>${icon('back')}</button>
        <button type="button" class="btn small" data-action="calendar-today">Этот месяц</button>
        <button type="button" class="btn small" data-action="calendar-next" aria-label="Следующий месяц" ${month === '9999-12' ? 'disabled' : ''}>${icon('arrow')}</button>
      </div>
    </div><div id="calendar-agenda" aria-live="polite" aria-busy="true"><p class="loading">Загружаем расписание…</p></div>`;
}

function calendarAgenda(entries) {
  if (!entries.length) return '<div class="panel empty"><p>На этот месяц публикаций нет. Дату можно назначить в готовом пакете.</p></div>';
  const days = new Map();
  for (const entry of entries) {
    const date = entry.dateTime.slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(entry);
  }
  return [...days].map(([date, items]) => `<section class="panel calendar-day">
    <h3 class="calendar-date"><time datetime="${date}">${safe(calendarDayFormat.format(new Date(`${date}T12:00:00Z`)))}</time></h3>
    <ul class="calendar-entries">${items.map((item) => `<li class="calendar-entry">
      <time class="calendar-time" datetime="${safe(item.dateTime)}">${safe(item.dateTime.slice(11))}</time>
      <span class="calendar-topic"><span class="status calendar-channel ${safe(item.channel)}">${labels[item.channel]}</span>
        <button type="button" class="calendar-title" data-action="batch" data-id="${item.batchId}" aria-label="Открыть пакет поста «${safe(item.title)}»">${safe(item.title)}</button>
        ${publicationBadge(item.manualPublication || item.publication)}${publicationLink(item.manualPublication || item.publication)}</span>
      <button type="button" class="btn small" data-action="schedule-post" data-id="${item.postId}" aria-label="Расписание поста «${safe(item.title)}»">${icon('pencil')} Изменить</button>
    </li>`).join('')}</ul></section>`).join('');
}

async function refreshCalendar(key) {
  const month = state.calendarMonth;
  const query = new URLSearchParams({ project: state.projectId, month });
  const agenda = $('#calendar-agenda');
  if (!agenda) return;
  agenda.setAttribute('aria-busy', 'true');
  try {
    const { entries, timeZone } = await api(`/calendar?${query}`);
    if (key !== state.key) return;
    const signature = JSON.stringify(entries);
    if (timeZone) {
      currentProject().time_zone = timeZone;
      $('[data-calendar-zone]', workspace).textContent = zoneNotice(timeZone);
    }
    if (agenda.dataset.signature !== signature) {
      agenda.innerHTML = calendarAgenda(entries);
      agenda.dataset.signature = signature;
    }
  } catch (error) {
    if (key === state.key) {
      delete agenda.dataset.signature;
      agenda.innerHTML = `<p class="error" role="alert">${safe(error.message)}</p><button type="button" class="btn small" data-action="calendar-retry">Повторить</button>`;
    }
  } finally {
    agenda.setAttribute('aria-busy', 'false');
  }
}

const materialsPath = (projectId, id = '') => `/projects/${projectId}/materials${id ? '/' + id : ''}`;

function materialCards(items) {
  if (!items.length) return '<p class="panel empty">Добавьте кейс, чтобы подготовить из него неделю публикаций.</p>';
  return `<ul class="material-list">${items.map((item) => `<li class="panel material-card">
    ${item.hasImage ? `<img class="material-cover" loading="lazy" src="${apiBase}${materialsPath(state.projectId, item.id)}/image" alt="">` : ''}
    <div class="material-body">
      <h2 class="section-title">${safe(item.title)}</h2>
      <p>${safe(item.context)}</p>
      ${item.sourceUrl ? `<a href="${safe(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Открыть источник</a>` : ''}
      <div class="material-actions">
        <button type="button" class="btn primary small" data-action="material-package" data-id="${item.id}" ${modelAvailable() ? '' : 'disabled title="Для проекта нужно подключить ИИ"'}>${icon('stack')} Создать пакет из материала</button>
        <button type="button" class="btn text small" data-action="edit-material" data-id="${item.id}">Открыть</button>
        <button type="button" class="btn text small" data-action="material-photo" data-id="${item.id}">${item.hasImage ? 'Заменить фото' : 'Добавить фото'}</button>
      </div>
    </div>
  </li>`).join('')}</ul>`;
}

function materialsPage() {
  return `<header class="page-head"><div><h1 tabindex="-1">Материалы</h1><p class="lede">Кейсы, факты и фотографии проекта «${safe(currentProject().name)}».</p></div>
    <button type="button" class="btn primary" data-action="add-material">${icon('plus')} Добавить материал</button></header>
    <div id="material-list" aria-live="polite" aria-busy="true"><p class="loading">Загружаем материалы…</p></div>`;
}

async function refreshMaterials(key) {
  const list = $('#material-list');
  list.setAttribute('aria-busy', 'true');
  try {
    const items = await api(materialsPath(state.projectId));
    if (key !== state.key) return;
    state.materials = items;
    list.innerHTML = materialCards(items);
  } catch (error) {
    if (key !== state.key) return;
    list.innerHTML = `<p class="error">${safe(error.message)}</p><button type="button" class="btn small" data-action="refresh-materials">Повторить</button>`;
  } finally {
    list.setAttribute('aria-busy', 'false');
  }
}

function materialDialog(item) {
  const area = (name, label, placeholder) => `<label class="field"><span>${label}</span><textarea name="${name}" rows="3" maxlength="470" placeholder="${placeholder}" required>${safe(item?.[name])}</textarea></label>`;
  dialog.innerHTML = `<form id="material-form" data-project="${state.projectId}" data-id="${item?.id || ''}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">${item ? 'Материал' : 'Новый материал'}</h2>${closeButton()}</header>
    <div class="dialog-body">
      <label class="field"><span>Название</span><input name="title" maxlength="120" value="${safe(item?.title)}" required autofocus></label>
      <label class="field"><span>Ссылка на источник</span><input name="sourceUrl" type="url" maxlength="350" value="${safe(item?.sourceUrl)}" placeholder="https://"></label>
      ${area('context', 'Ситуация', 'С какой задачей или вопросом пришли')}
      ${area('actions', 'Что сделали', 'Перечислите действия и проверенные факты')}
      ${area('result', 'Результат', 'Что получилось или какой вывод сделали')}
      <p class="error" role="alert" data-error hidden></p>
    </div>
    <footer class="dialog-foot">${item ? '<button type="button" class="btn text" data-action="delete-material">Удалить материал</button>' : ''}
      <button type="submit" class="btn primary">Сохранить материал</button></footer>
  </form>`;
  dialog.showModal();
}

function materialPhotoDialog(item) {
  dialog.innerHTML = `<form id="material-photo-form" data-project="${state.projectId}" data-id="${item.id}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">Фото материала</h2>${closeButton()}</header>
    <div class="dialog-body">
      <p>${safe(item.title)}</p>
      ${item.hasImage ? `<img class="post-image-preview" src="${apiBase}${materialsPath(state.projectId, item.id)}/image" alt="Фото материала">` : ''}
      <label class="field"><span>Выберите JPG или PNG до 4 МБ</span><input name="image" type="file" accept="image/jpeg,image/png" required></label>
      <p class="hint">Фото прикрепится к первому посту новых пакетов из этого материала.</p>
      <p class="error" role="alert" data-error hidden></p>
    </div>
    <footer class="dialog-foot">${item.hasImage ? '<button type="button" data-action="delete-material-photo" class="btn text">Убрать фото</button>' : ''}
      <button type="submit" class="btn primary">Сохранить фото</button></footer>
  </form>`;
  dialog.showModal();
}

function materialPackageDialog(item) {
  const options = Object.entries(labels).map(([id, label]) => `<label class="pill"><input type="checkbox" name="channel" value="${id}" ${id === 'telegram' || id === 'vk' ? 'checked' : ''}>${label}</label>`).join('');
  dialog.innerHTML = `<form id="material-package-form" data-project="${state.projectId}" data-id="${item.id}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">Создать пакет из материала</h2>${closeButton()}</header>
    <div class="dialog-body">
      <p>${safe(item.title)}</p>
      <p class="hint">ИИ предложит пять тем на основе этого материала. Проверьте темы перед генерацией постов.</p>
      <fieldset class="field"><legend>Формат и площадки</legend><div class="batch-tools">${options}</div></fieldset>
      <p class="error" role="alert" data-error hidden></p>
    </div>
    <footer class="dialog-foot"><button type="submit" class="btn primary">Создать план</button></footer>
  </form>`;
  dialog.showModal();
}

function clientsPage() {
  const rows = state.clients.map((client) => {
    const titles = state.projects.filter((project) => client.projectIds.includes(project.id)).map((project) => project.name);
    return `<li class="client-row">
      <div><h2>${safe(client.name)}</h2><p class="hint">${safe(client.login)}</p></div>
      <div><span class="status ${client.enabled ? 'ready' : 'draft'}">${client.enabled ? 'Доступ открыт' : 'Доступ закрыт'}</span><p class="hint">${safe(titles.join(', ') || 'Без проектов')}</p></div>
      <button type="button" class="btn small" data-action="edit-client" data-id="${client.id}" aria-label="Настроить доступ для ${safe(client.name)}">${icon('pencil')} Настроить</button>
    </li>`;
  }).join('');
  return `<header class="page-head"><div><h1 tabindex="-1">Клиенты</h1><p class="lede">Каждый клиент входит со своим паролем и видит только назначенные ему проекты.</p><a href="/client/" target="_blank" rel="noopener">Страница входа для клиентов</a></div><button type="button" class="btn primary" data-action="add-client">${icon('plus')} Добавить клиента</button></header>${rows ? `<ul class="panel client-list">${rows}</ul>` : '<div class="panel empty"><p>В списке пока нет клиентов.</p></div>'}`;
}

function emptyProjectsPage() {
  const text = clientPortal ? 'Попросите студию назначить вам проект.' : 'Добавьте проект, чтобы начать работу.';
  return `<header class="page-head"><div><h1 tabindex="-1">Нет доступных проектов</h1><p class="lede">${text}</p></div></header>`;
}

function modelAvailable() {
  return state.mode === 'ai' || Boolean(state.projectId && state.projectId === state.pilotProjectId);
}

function canGenerate(batch) {
  return (state.mode === 'ai' && batch.provider === state.provider) || (batch.provider === 'studio-qwen' && state.pilotProjectId === batch.project_id);
}

function renderBadge() {
  const studio = Boolean(state.projectId && state.projectId === state.pilotProjectId);
  const badge = $('#mode');
  const label = studio ? 'Qwen2.5 7B' : state.mode === 'ai' ? `ИИ подключён · ${state.providerName}` : 'ИИ не подключён';
  badge.innerHTML = `<span class="mode-dot" aria-hidden="true"></span>${safe(label)}`;
  badge.title = studio ? 'Тексты готовит компьютер студии' : state.mode === 'ai' ? `Модель: ${state.model}` : 'Добавьте ключ в разделе «ИИ и ключи».';
  badge.classList.toggle('active', studio || state.mode === 'ai');
  badge.hidden = false;
}

// После сохранения «ИИ и ключи»: провайдер/модель/ключ применяются без перезапуска — обновляем индикатор в шапке.
async function refreshAi() {
  const next = await api('/state');
  for (const name of ['mode', 'model', 'provider', 'providerName', 'zaiImagesEnabled']) state[name] = next[name];
  renderBadge();
}

function render(focus = false) {
  renderBadge();
  side();
  const page = isSeoView(state.view) ? () => seo.page(state.view) : { new: newPage, materials: materialsPage, history: historyPage, batch: batchPage, calendar: calendarPage, clients: clientsPage }[state.view];
  workspace.innerHTML = state.view === 'clients' || currentProject() ? page() : emptyProjectsPage();
  if (focus) $('h1', workspace)?.focus();
}

async function refreshList(key) {
  const rows = await api(`/batches?project=${state.projectId}`);
  if (key !== state.key) return;
  if (JSON.stringify(state.batches) === JSON.stringify(rows)) return;
  state.batches = rows;
  const section = $('#batch-list');
  if (section) section.innerHTML = listMarkup(state.view === 'new' ? rows.slice(0, 4) : rows);
}

// Адрес раздела модуля «Сайт» (?view=seo-…): F5 и «Назад» возвращают на тот же экран.
function syncAddress(view, mode) {
  if (mode === 'none' || clientPortal) return;
  const want = isSeoView(view) ? view : '';
  if ((new URLSearchParams(location.search).get('view') || '') === want) return;
  history[mode === 'replace' ? 'replaceState' : 'pushState']({ view }, '', want ? `${location.pathname}?view=${want}` : location.pathname);
}

function navigate(view, focus = true, address = 'push') {
  syncAddress(view, address);
  state.view = view;
  const key = ++state.key;
  render(focus);
  if (!state.projectId || view === 'clients') return;
  if (isSeoView(view)) void seo.load(view, key, focus ? 'h1' : '');
  else if (view === 'calendar') void refreshCalendar(key);
  else if (view === 'materials') void refreshMaterials(key);
  else refreshList(key).catch((error) => notify(error.message));
}

async function openBatch(id) {
  const key = ++state.key;
  const batch = await api(`/batches/${id}`);
  if (key !== state.key) return;
  state.batch = batch;
  navigate('batch');
}

function tariffDialog(project, tariff) {
  const money = new Intl.NumberFormat('ru', {maximumFractionDigits:2,style:'currency',currency:'RUB'}).format;
  const budget = tariff.budget;
  const month = new Intl.DateTimeFormat('ru', {month:'long', year:'numeric', timeZone:'UTC'}).format(new Date(tariff.month + '-01T12:00:00Z'));
  const owner = state.role === 'admin';
  const quantity = (name, label, value, max) => `<label class="field"><span>${label}</span><input type="number" min="0" max="${max}" step="1" name="${name}" value="${value}" required></label>`;
  dialog.innerHTML = `<form id="tariff-form" data-project="${project.id}" data-month="${tariff.month}" data-revision="${tariff.revision}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">Тариф проекта «${safe(project.name)}»</h2>${closeButton()}</header>
    <div class="dialog-body"><p>${safe(month)} · по московскому времени</p>
      <p><strong>Осталось материалов — ${tariff.remaining} из ${tariff.limit}</strong><br>Готово — ${tariff.completed}, в работе — ${tariff.reserved}.</p>
      <p>В месяц входит ${tariff.base}. Дополнительно на этот месяц — ${tariff.additional}. Один материал — статья или пост с версиями для выбранных соцсетей. При запуске пакета места резервируются. При ошибке места для незавершённых текстов возвращаются.</p>
      <p>Генерация иллюстраций — ${tariff.images.used} из ${tariff.images.limit} запросов. Лимиты общие для всех пользователей проекта.</p>
      <p><strong>Бюджет на посты, статьи и иллюстрации — ${money(budget.limitRub)} в месяц</strong><br>
        Израсходовано ${money(budget.spentRub)} · В резерве ${money(budget.reservedRub)} · Доступно ${money(budget.remainingRub)}.</p>
      <p class="hint">Расчётный курс — ${money(budget.usdRub)} за доллар. Перед платным текстовым запросом резервируется его верхняя стоимость. После ответа расход уточняется по токенам. При потере ответа резерв сохраняется до конца месяца.</p>
      ${owner ? `<div class="two-fields">${quantity('base','Материалов в месяц',tariff.base,1000000)}${quantity('additional','Дополнительные материалы на этот месяц',tariff.additional,1000000)}</div>
        ${quantity('imageLimit','Запросов на иллюстрации в месяц',tariff.images.limit,10000)}
        ${quantity('budgetRub','Общий месячный бюджет контента, ₽',budget.limitRub,1000000)}
        <p class="hint">Укажите общее число дополнительных материалов, согласованных с клиентом на этот месяц. Оплата оформляется отдельно.</p>` : ''}
      <p class="error" role="alert" data-error hidden></p></div>
    <footer class="dialog-foot"><button class="btn" type="button" data-action="close">Закрыть</button>
      ${owner ? '<button class="btn primary" type="submit">Сохранить тариф</button>' : ''}</footer></form>`;
  dialog.showModal();
}

function projectDialog(project) {
  const text = (name, label, max, attrs = '') => `<label class="field"><span>${label}</span><input name="${name}" maxlength="${max}" ${attrs} value="${safe(project?.[name])}"></label>`;
  const area = (name, label, max, rows) => `<label class="field"><span>${label}</span><textarea name="${name}" maxlength="${max}" rows="${rows}">${safe(project?.[name])}</textarea></label>`;
  const selected = project?.time_zone || defaultTimeZone;
  const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const extra = [...new Set([selected, detected, ...(Intl.supportedValuesOf?.('timeZone') || [])])]
    .filter((timeZone) => timeZone && !timeZoneNames.has(timeZone));
  const option = (timeZone) => `<option value="${safe(timeZone)}" ${timeZone === selected ? 'selected' : ''}>${safe(timeZoneLabel(timeZone))}</option>`;
  const zoneField = `<label class="field"><span>Часовой пояс проекта</span><select name="timeZone" required>
    ${[...timeZoneNames.keys()].map(option).join('')}<optgroup label="Другие часовые пояса">${extra.map(option).join('')}</optgroup>
    </select></label>`;
  dialog.innerHTML = `<form id="project-form" data-id="${project?.id || ''}"><header class="dialog-head"><h2 class="section-title" id="dialog-title">${project ? 'Настройки проекта' : 'Новый проект'}</h2>${closeButton()}</header><div class="dialog-body"><div class="two-fields">${text('name', 'Название', 100, 'required autofocus')}${text('city', 'Город', 100)}</div>${zoneField}${area('audience', 'Аудитория', 1000, 2)}${area('tone', 'Стиль и требования', 1000, 2)}${area('facts', 'Услуги и факты', 5000, 4)}${text('link', 'Ссылка на сайт', 500, 'type="url" placeholder="https://"')}<p class="error" role="alert" data-error hidden></p></div><footer class="dialog-foot"><button class="btn" type="button" data-action="close">Отмена</button><button class="btn primary" type="submit">Сохранить проект</button></footer></form>`;
  dialog.showModal();
}

function clientDialog(client) {
  const assignments = state.projects.map((project) => `<label class="client-option">
    <input type="checkbox" name="projectIds" value="${project.id}" ${client?.projectIds.includes(project.id) ? 'checked' : ''}>
    ${safe(project.name)}</label>`).join('');
  dialog.innerHTML = `<form id="client-form" data-id="${client?.id || ''}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">${client ? 'Доступ клиента' : 'Новый клиент'}</h2>${closeButton()}</header>
    <div class="dialog-body">
      <div class="two-fields">
        <label class="field"><span>Имя клиента</span><input name="name" maxlength="100" required value="${safe(client?.name)}" autofocus></label>
        <label class="field"><span>Логин</span><input name="login" minlength="3" maxlength="40" autocomplete="off" autocapitalize="none" pattern="[A-Za-z0-9][A-Za-z0-9_.\\-]{2,39}" placeholder="studio-client" ${client ? 'readonly' : 'required'} value="${safe(client?.login)}"></label>
      </div>
      ${client ? '' : '<p class="hint">Пароль появится после нажатия «Создать доступ». Вы сможете скопировать ссылку, логин и пароль для клиента.</p>'}
      <fieldset><legend>Доступные проекты</legend><div class="client-options">${assignments || '<p class="hint">Сначала добавьте проект.</p>'}</div><p class="hint">Если ничего не выбрать, клиент войдёт в пустой кабинет.</p></fieldset>
      ${client ? `<label class="client-option"><input type="checkbox" name="enabled" ${client.enabled ? 'checked' : ''}> Разрешить вход</label>` : ''}
      <p class="error" role="alert" data-error hidden></p>
    </div>
    <footer class="dialog-foot">${client ? `<button class="btn text" type="button" data-action="reset-client" data-id="${client.id}">Сбросить пароль</button>` : ''}
      <button class="btn" type="button" data-action="close">Отмена</button>
      <button class="btn primary" type="submit">${client ? 'Сохранить доступ' : 'Создать доступ'}</button>
    </footer>
  </form>`;
  if (!dialog.open) dialog.showModal();
}

function resetClientDialog(client) {
  dialog.innerHTML = `<form id="reset-client-form" data-id="${client.id}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">Сбросить пароль?</h2>${closeButton()}</header>
    <div class="dialog-body"><p>Клиенту «${safe(client.name)}» потребуется новый пароль. Все его открытые сеансы завершатся.</p>
      <p class="error" role="alert" data-error hidden></p></div>
    <footer class="dialog-foot"><button class="btn" type="button" data-action="edit-client" data-id="${client.id}" autofocus>Назад</button><button class="btn primary" type="submit">Выдать новый пароль</button></footer>
  </form>`;
  $('button[autofocus]', dialog).focus();
}

function issuedAccess({ client, password }) {
  const url = new URL('/client/', location.origin).href;
  dialog.innerHTML = `<div class="dialog-head"><h2 class="section-title" id="dialog-title">Доступ для ${safe(client.name)}</h2>${closeButton()}</div>
    <div class="dialog-body">
      <p>Скопируйте данные перед закрытием. Пароль показывается один раз.</p>
      <div class="two-fields">
        <label class="field"><span>Логин</span><input data-issued-login readonly value="${safe(client.login)}"></label>
        <label class="field"><span>Пароль</span><input data-issued-password readonly value="${safe(password)}"></label>
      </div>
      <a href="${safe(url)}" target="_blank" rel="noopener" data-issued-url>Страница входа для клиентов</a>
    </div>
    <div class="dialog-foot"><button class="btn" type="button" data-action="close">Готово</button><button class="btn primary" type="button" data-action="copy-access">${icon('copy')} Скопировать данные</button></div>`;
  $('[data-action="copy-access"]', dialog).focus();
}

function rememberClient(client) {
  state.clients = [...state.clients.filter((row) => row.id !== client.id), client]
    .sort((first, second) => first.name.localeCompare(second.name, 'ru') || first.login.localeCompare(second.login));
  if (state.view === 'clients') render();
}

function closeButton() {
  return `<button type="button" class="icon-button" data-action="close" aria-label="Закрыть">${icon('close')}</button>`;
}

async function openGuides() {
  const guides=await api('/guides');
  const names={admin:'Руководство администратора',client:'Руководство клиента'};
  const roles=Object.keys(guides);
  const chooser=roles.length>1 ? '<label>Выберите руководство<select data-guide-role>'+roles.map(r=>'<option value="'+r+'">'+names[r]+'</option>').join('')+'</select></label>' : '<h3>'+names[roles[0]]+'</h3>';
  const sections=role=>guides[role].map(([title,steps],i)=>'<details class="howto"'+(i===0?' open':'')+'><summary>'+safe(title)+'<span class="guide-count">'+steps.length+' '+(steps.length%10===1&&steps.length%100!==11?'шаг':steps.length%10>=2&&steps.length%10<=4&&(steps.length%100<12||steps.length%100>14)?'шага':'шагов')+'</span></summary><div class="howto-body"><ol class="steps">'+steps.map(step=>'<li>'+safe(step)+'</li>').join('')+'</ol></div></details>').join('');
  const tools='<div class="guide-tools"><p class="hint">Разделы раскрываются по щелчку. Шаги — по порядку.</p><button type="button" class="btn text small" data-guide-toggle>Развернуть все</button></div>';
  dialog.innerHTML='<header class="dialog-head"><h2 class="section-title" id="dialog-title">Руководства</h2>'+closeButton()+'</header><div class="dialog-body guide-reader">'+chooser+tools+'<section class="guide-sections" data-guide-sections>'+sections(roles[0])+'</section></div>';
  const select=dialog.querySelector('[data-guide-role]');
  if(select) select.onchange=()=>{dialog.querySelector('[data-guide-sections]').innerHTML=sections(select.value);};
  const toggle=dialog.querySelector('[data-guide-toggle]');
  toggle.onclick=()=>{const all=[...dialog.querySelectorAll('[data-guide-sections] details')];const open=!all.every(d=>d.open);all.forEach(d=>{d.open=open;});toggle.textContent=open?'Свернуть все':'Развернуть все';};
  if(!dialog.open) dialog.showModal();
}
$('#openGuides').addEventListener('click',()=>openGuides().catch(error=>notify(error.message)));
$('#openGuides').disabled=false;

function publicationBadge(job) {
  if (job?.publishedAt) return '<span class="status ready">Опубликовано вручную</span>';
  const state = job?.state;
  if (!state) return '<small class="hint publication-mode">Вручную</small>';
  const css = { queued: 'queued', processing: 'running', sending: 'running', forwarded: 'queued', published: 'ready', failed: 'failed', uncertain: 'failed' }[state];
  return `<span class="status ${css}">${publicationLabels[state]}</span>`;
}

function publicationLink(job) {
  if (!job?.url) return '';
  return `<a href="${safe(job.url)}" target="_blank" rel="noopener noreferrer" class="publication-link">${job.state === 'forwarded' ? 'Сообщение в Telegram' : 'Открыть пост'}</a>`;
}

function batchScheduleDialog(batch, settings) {
  const timeZone = settings.timeZone || projectZone();
  const today = dateInZone(timeZone);
  const fields = batch.channels.map((channel) => {
    const connected = settings.enabled && settings.connections[channel] && settings.automaticChannels.includes(channel);
    return `<fieldset class="schedule-channel" data-batch-rule="${channel}">
      <legend>${labels[channel]}</legend>
      <label class="client-option"><input type="checkbox" data-plan-enabled checked> Запланировать на этой площадке</label>
      <div class="batch-rule-fields">
        <div class="two-fields">
          <label class="field"><span>Начать с</span><input type="date" data-start value="${today}" required></label>
          <label class="field"><span>Время</span><input type="time" data-time value="10:00" required></label>
        </div>
        <fieldset class="batch-days"><legend>Дни недели</legend><div class="pills">${planWeekdays.map((day, index) =>
          `<label class="pill"><input type="checkbox" data-weekday value="${index + 1}">${day}</label>`).join('')}</div></fieldset>
        ${connected ? '<label class="client-option"><input type="checkbox" data-auto> Отправлять автоматически</label>' : '<p class="hint">Ручная публикация. Автоотправку можно включить после подключения площадки.</p>'}
      </div>
    </fieldset>`;
  }).join('');
  dialog.innerHTML = `<form id="batch-schedule-form" data-id="${batch.id}" data-time-zone="${safe(timeZone)}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">Расписание пакета</h2>${closeButton()}</header>
    <div class="dialog-body">
      <p class="hint">Для постов без даты. ${safe(zoneNotice(timeZone))}.</p>
      ${fields}<div data-batch-preview aria-live="polite" hidden></div><p class="error" role="alert" data-error hidden></p>
    </div>
    <footer class="dialog-foot">
      <button type="button" class="btn" data-action="close">Отмена</button>
      <button type="submit" class="btn" value="preview">Предпросмотр</button>
      <button type="submit" class="btn primary" value="apply" disabled>Сохранить расписание</button>
    </footer>
  </form>`;
  dialog.showModal();
}

function batchScheduleRules(form) {
  const chosen = Array.from(form.querySelectorAll('[data-batch-rule]')).filter((row) => $('[data-plan-enabled]', row).checked);
  return Object.fromEntries(chosen.map((row) => [row.dataset.batchRule, {
    startDate: $('[data-start]', row).value,
    time: $('[data-time]', row).value,
    weekdays: Array.from(row.querySelectorAll('[data-weekday]:checked'), (input) => Number(input.value)),
    automatic: Boolean($('[data-auto]', row)?.checked),
  }]));
}

function batchPreviewMarkup(preview) {
  if (!preview.entries.length) return '<p class="notice">У постов для выбранных площадок уже есть даты.</p>';
  const groups = Object.entries(preview.existing).map(([channel, alreadyPlanned]) => {
    const entries = preview.entries.filter((entry) => entry.channel === channel).map(({ title, dateTime, automatic }) =>
      `<li><time datetime="${safe(dateTime)}">${safe(calendarDayFormat.format(new Date(`${dateTime.slice(0, 10)}T12:00:00Z`)))}, ${safe(dateTime.slice(11))}</time><span>${safe(title)}${automatic ? ' · автоотправка' : ''}</span></li>`).join('');
    return `<section class="batch-preview-group"><h3>${labels[channel]}</h3>${alreadyPlanned ? `<p class="hint">Уже с датой: ${alreadyPlanned}</p>` : ''}${entries ? `<ol>${entries}</ol>` : ''}</section>`;
  }).join('');
  return `<h3 class="section-title">Новые даты: ${preview.entries.length}</h3>${groups}`;
}

function connectionsDialog(projectId, settings) {
  const rows = Object.entries(socialOptions).map(([kind, option]) => {
    const saved = settings.connections[kind];
    return `<li class="social-row"><div><strong>${option.title}</strong><p class="hint">${safe(saved?.target || 'Не подключено')}</p></div>
      <button type="button" class="btn small" data-action="edit-connection" data-id="${kind}" ${settings.enabled ? '' : 'disabled'}>Настроить</button></li>`;
  }).join('');
  dialog.innerHTML = `<header class="dialog-head"><h2 class="section-title" id="dialog-title">Соцсети и уведомления</h2>${closeButton()}</header>
    <div class="dialog-body" data-project-connections="${projectId}">
      ${settings.enabled ? '' : '<p class="notice">Для подключения администратору студии нужно включить хранилище ключей.</p>'}
      <ul class="social-list">${rows}</ul></div>
    <footer class="dialog-foot"><button type="button" class="btn" data-action="close">Закрыть</button></footer>`;
  if (!dialog.open) dialog.showModal();
}

function connectionForm(projectId, kind, saved) {
  const option = socialOptions[kind];
  dialog.innerHTML = `<form id="connection-form" data-id="${kind}" data-project="${projectId}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">${option.title}</h2>${closeButton()}</header>
    <div class="dialog-body"><p class="hint">${option.help}</p>
      ${kind === 'dzen' ? '<p><a href="https://t.me/zen_sync_bot" target="_blank" rel="noopener noreferrer">Открыть Синхробот Дзена</a></p>' : ''}
      <label class="field"><span>${option.target}</span><input name="target" value="${safe(saved?.target)}" placeholder="${option.placeholder}" required maxlength="40" autofocus></label>
      <label class="field"><span>${option.secret}</span><input type="password" name="token" autocomplete="new-password" maxlength="1024" ${saved ? '' : 'required'}></label>
      ${saved ? '<p class="hint">Оставьте поле ключа пустым, чтобы сохранить прежний.</p>' : ''}
      ${saved ? '<div><button type="button" class="btn small" data-action="check-social">Проверить сохранённое подключение</button><p class="hint connection-result" data-connection-check role="status" hidden></p></div>' : ''}
      <p class="error" role="alert" data-error hidden></p>
    </div>
    <footer class="dialog-foot">
      ${saved ? '<button type="button" class="btn text" data-action="disconnect-social">Отключить</button>' : ''}
      <button type="button" class="btn" data-action="back-connections">Назад</button>
      <button type="submit" class="btn primary">Сохранить подключение</button>
    </footer>
  </form>`;
  $('input[autofocus]', dialog)?.focus();
}

function scheduleDialog(post) {
  const timeZone = post.timeZone || projectZone();
  const recordedAt = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  const fields = post.channels.map((channel) => {
    const job = post.publications[channel];
    const manual = post.manualPublications[channel];
    const locked = job && ['processing', 'sending', 'forwarded', 'published', 'uncertain'].includes(job.state);
    const connected = post.settings.enabled && post.settings.connections[channel];
    const notice = { sent: 'Уведомление отправлено.', failed: 'Не удалось отправить уведомление.', uncertain: 'Отправка уведомления не подтверждена.' }[job?.notice];
    return `<section class="schedule-channel"><div class="schedule-field">
      <label class="field"><span>${labels[channel]}</span>
        <input type="datetime-local" name="${channel}" value="${safe(post.dates[channel])}" step="60" ${locked || manual ? 'readonly' : ''}>
      </label>
      ${locked ? '' : `<button type="button" class="btn text small" data-action="clear-scheduled-date" data-id="${channel}" aria-label="Убрать дату для ${labels[channel]}" ${manual ? 'hidden' : ''}>Убрать дату</button>`}
      </div><label class="client-option">
        <input type="checkbox" data-automatic value="${channel}" ${job ? 'checked' : ''} ${connected || job ? 'data-can-auto' : ''} ${locked || manual || (!connected && !job) ? 'disabled' : ''}>
        Отправить автоматически
      </label>
      ${!connected && !job ? '<p class="hint">Для автоотправки подключите площадку в настройках проекта.</p>' : ''}
      ${channel === 'instagram' && connected && !job ? '<p class="hint">Для автоотправки в Instagram нужно фото JPG и подпись до 2200 символов.</p>' : ''}
      ${channel === 'dzen' && connected && !job ? '<p class="hint">Автоотправка в канал-посредник Telegram. Выход поста проверяется в Дзене.</p>' : ''}
      ${channel === 'telegram' && post.hasImage ? '<p class="hint">Подпись к картинке в Telegram до 1024 символов.</p>' : ''}
      ${job ? `<div class="publication-info">${publicationBadge(job)}${publicationLink(job)}${notice ? `<p class="hint">${notice}</p>` : ''}</div>` : ''}
      ${job?.error ? `<p class="hint">${safe(job.error)}</p>` : ''}
      ${job?.state === 'failed' ? '<p class="hint">Чтобы повторить отправку, назначьте новую дату и время.</p>' : ''}
      ${job?.state === 'uncertain' ? `<div class="publication-info">
        <button type="button" class="btn small" data-action="resolve-publication" data-id="${channel}" data-published="true">Пост вышел</button>
        <button type="button" class="btn small" data-action="resolve-publication" data-id="${channel}" data-published="false">Поста нет на площадке</button>
      </div>` : ''}
      ${job?.state === 'forwarded' ? `<div class="manual-publication">
        <label class="field"><span>Ссылка на пост в Дзене (необязательно)</span><input type="url" data-dzen-confirm-link maxlength="1000" placeholder="https://dzen.ru/"></label>
        <div><button type="button" class="btn small" data-action="resolve-publication" data-id="dzen" data-published="true">Подтвердить выход в Дзене</button></div>
      </div>` : ''}
      ${job ? '' : `<label class="client-option">
        <input type="checkbox" data-manual value="${channel}" ${manual ? 'checked data-saved-manual' : ''}>
        Отметить опубликованным вручную
      </label>
      <div class="manual-publication" data-manual-fields ${manual ? '' : 'hidden'}>
        <label class="field"><span>Ссылка на опубликованный пост (необязательно)</span><input type="url" data-manual-url maxlength="1000" value="${safe(manual?.url)}" placeholder="https://" ${manual ? '' : 'disabled'}></label>
        ${manual ? `<div class="publication-info">${publicationBadge(manual)}${publicationLink(manual)}</div>
          <p class="hint">Отметка сохранена <time datetime="${safe(manual.publishedAt)}">${safe(recordedAt.format(new Date(manual.publishedAt)))}</time>.</p>`
          : '<p class="hint">Если даты нет, запись появится в календаре на сегодня.</p>'}
      </div>`}</section>`;
  }).join('');
  dialog.innerHTML = `<form id="schedule-form" data-id="${post.postId}" data-revision="${post.revision}" data-time-zone="${safe(timeZone)}">
    <header class="dialog-head"><h2 class="section-title" id="dialog-title">Расписание поста</h2>${closeButton()}</header>
    <div class="dialog-body">
      <p class="post-title">${safe(post.title)}</p>
      <p class="hint">${safe(zoneNotice(timeZone))}. Для отправки из кабинета включите автоотправку у нужной площадки.</p>
      ${fields}
      <p class="error" role="alert" data-error hidden></p>
    </div>
    <footer class="dialog-foot"><button class="btn" type="button" data-action="close">Отмена</button>
      <button class="btn primary" type="submit">Сохранить расписание</button></footer>
  </form>`;
  if (!dialog.open) dialog.showModal();
}

dialog.addEventListener('change', (event) => {
  const input = event.target;
  if (input.form?.id !== 'schedule-form') return;
  if (!input.matches('[data-automatic], [data-manual]')) return;
  const row = input.closest('.schedule-channel');
  const mark = $('[data-manual]', row);
  if (!mark) return;
  const auto = $('[data-automatic]', row);
  const date = input.form.elements[input.value];
  const lockDate = mark.checked && mark.hasAttribute('data-saved-manual');
  if (lockDate) date.value = date.defaultValue;
  date.readOnly = lockDate;
  $('[data-action="clear-scheduled-date"]', row).hidden = lockDate;
  $('[data-manual-fields]', row).hidden = !mark.checked;
  $('[data-manual-url]', row).disabled = !mark.checked;
  if (auto) {
    mark.disabled = auto.checked;
    auto.disabled = mark.checked || !auto.hasAttribute('data-can-auto');
  }
});

dialog.addEventListener('input', (event) => {
  if (event.target.matches('#post-form[data-comparing] .post-version-editor textarea')) {
    renderPostDiff(event.target);
    return;
  }
  const form = event.target.form;
  if (form?.id !== 'batch-schedule-form') return;
  if (event.target.matches('[data-plan-enabled]')) {
    const row = event.target.closest('[data-batch-rule]');
    const show = event.target.checked;
    $('.batch-rule-fields', row).hidden = !show;
    row.querySelectorAll('.batch-rule-fields input').forEach((input) => { input.disabled = !show; });
  }
  planPreviews.delete(form);
  $('[value="apply"]', form).disabled = true;
  $('[data-batch-preview]', form).hidden = true;
});

dialog.addEventListener('scroll', (event) => {
  const field = event.target;
  if (field.matches('#post-form[data-comparing] .post-version-editor textarea')) {
    $('[data-diff-after]', field.parentElement).scrollTop = field.scrollTop;
  }
}, true);

function diffPostText(before, after) {
  const tokenize = (text) => Array.from(text.matchAll(/[\p{L}\p{M}\p{N}_]+|[^\s]/gu),
    (match) => ({ text: match[0], start: match.index }));
  const oldTokens = tokenize(before);
  const newTokens = tokenize(after);
  let oldHtml = '';
  let newHtml = '';
  let oldPosition = 0;
  let newPosition = 0;

  function appendDifference(oldEnd, newEnd) {
    const removed = before.slice(oldPosition, oldEnd);
    const added = after.slice(newPosition, newEnd);
    const oldText = safe(removed);
    if (removed === added) {
      oldHtml += oldText;
      newHtml += oldText;
      return;
    }
    const newText = safe(added);
    const oldHasText = Boolean(removed.trim());
    const newHasText = Boolean(added.trim());
    if (oldHasText === newHasText) {
      oldHtml += removed ? '<mark>' + oldText + '</mark>' : '';
      newHtml += added ? '<mark>' + newText + '</mark>' : '';
    } else {
      oldHtml += oldHasText ? '<del>' + oldText + '</del>' : oldText;
      newHtml += newHasText ? '<ins>' + newText + '</ins>' : newText;
    }
  }

  function appendMatch(oldToken, newToken) {
    appendDifference(oldToken.start, newToken.start);
    const shared = safe(oldToken.text);
    oldHtml += shared;
    newHtml += shared;
    oldPosition = oldToken.start + oldToken.text.length;
    newPosition = newToken.start + newToken.text.length;
  }

  let start = 0;
  let oldEnd = oldTokens.length;
  let newEnd = newTokens.length;
  while (start < oldEnd && start < newEnd && oldTokens[start].text === newTokens[start].text) {
    appendMatch(oldTokens[start], newTokens[start]);
    start += 1;
  }
  while (oldEnd > start && newEnd > start && oldTokens[oldEnd - 1].text === newTokens[newEnd - 1].text) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const columns = newEnd - start + 1;
  const cells = (oldEnd - start + 1) * columns;
  // Very long rewrites still show the shared beginning and ending without a large comparison table.
  if (oldEnd > start && newEnd > start && cells <= 1_000_000) {
    const lengths = new Uint16Array(cells);
    for (let oldIndex = oldEnd - 1; oldIndex >= start; oldIndex -= 1) {
      for (let newIndex = newEnd - 1; newIndex >= start; newIndex -= 1) {
        const cell = (oldIndex - start) * columns + newIndex - start;
        lengths[cell] = oldTokens[oldIndex].text === newTokens[newIndex].text
          ? 1 + lengths[cell + columns + 1] : Math.max(lengths[cell + columns], lengths[cell + 1]);
      }
    }
    let oldIndex = start;
    let newIndex = start;
    while (oldIndex < oldEnd && newIndex < newEnd) {
      const cell = (oldIndex - start) * columns + newIndex - start;
      if (oldTokens[oldIndex].text === newTokens[newIndex].text) {
        appendMatch(oldTokens[oldIndex], newTokens[newIndex]);
        oldIndex += 1;
        newIndex += 1;
      } else if (lengths[cell + columns] >= lengths[cell + 1]) {
        oldIndex += 1;
      } else {
        newIndex += 1;
      }
    }
  }
  for (let oldIndex = oldEnd, newIndex = newEnd; oldIndex < oldTokens.length; oldIndex += 1, newIndex += 1) {
    appendMatch(oldTokens[oldIndex], newTokens[newIndex]);
  }
  appendDifference(before.length, after.length);
  return [oldHtml, newHtml];
}

function renderPostDiff(field) {
  const pair = field.closest('.post-versions');
  const [before, after] = diffPostText(field.defaultValue, field.value);
  $('[data-diff-before]', pair).innerHTML = before;
  const preview = $('[data-diff-after]', pair);
  preview.innerHTML = after;
  preview.toggleAttribute('data-ends-with-newline', field.value.endsWith('\n'));
  preview.scrollTop = field.scrollTop;
}

function renderSocialPreview(form) {
  const section = $('[data-social-preview]',form);
  if (section.hidden) return;
  const channel = $('[data-preview-channel]',section).value;
  const text = form.elements[channel].value.trim();
  const title = $('#dialog-title',form).textContent;
  const photo = $('[data-image-preview] img',form);
  const name = currentProject()?.name || '';
  const relay = channel === 'dzen';
  const count = Array.from(relay && text ? title + '\n\n' + text : text).length;
  const limit = channel === 'telegram' || relay ? (photo ? 1024 : 4096) : channel === 'instagram' ? 2200 : 0;
  const media = photo ? `<img class="social-post-photo" src="${safe(photo.getAttribute('src'))}" alt="Прикреплённое изображение поста">` : '';
  const body = `${relay && text ? `<h3>${safe(title)}</h3>` : ''}<p class="social-post-text">${safe(text) || 'Текст пока пуст.'}</p>`;
  const imageFirst = channel !== 'vk';
  $('[data-social-card]',section).innerHTML = `<article class="social-post" data-channel="${channel}" aria-label="Макет поста для ${labels[channel]}">
    <header><span class="social-avatar" aria-hidden="true">${safe(Array.from(name)[0])}</span><div><strong>${safe(name)}</strong><small>${labels[channel]}</small></div></header>
    ${imageFirst ? media : ''}<div class="social-post-copy">${body}</div>${imageFirst ? '' : media}
  </article>`;
  const hints = [limit ? `Символов: ${count} из ${limit}.` : `Символов: ${count}.`];
  if (form.elements[channel].value !== form.elements[channel].defaultValue) hints.push('Показаны несохранённые правки.');
  if (limit && count > limit) hints.push(`Для автоотправки сократите текст на ${count-limit} симв.`);
  if (channel === 'instagram' && !photo) hints.push('Для автоотправки в Instagram прикрепите JPG.');
  if (relay) hints.push('Показано сообщение для передачи в Дзен через Telegram.');
  $('[data-preview-hint]',section).textContent = hints.join(' ');
}

function showPostMode(form, preview) {
  $('[data-social-preview]',form).hidden = !preview;
  $('[data-post-editor]',form).hidden = preview;
  $('.dialog-foot',form).hidden = preview;
  for (const button of form.querySelectorAll('[data-post-mode]')) {
    button.setAttribute('aria-pressed',String((button.dataset.postMode === 'preview') === preview));
  }
  if (preview) renderSocialPreview(form);
}

function postDialog(post, preview = false) {
  const fields = state.batch.channels.map((key) => {
    const savedText = safe(post.content[key]);
    return `<div class="field" role="group" aria-labelledby="post-channel-${key}">
      <div class="text-field-header">
        <label class="label" id="post-channel-${key}" for="post-${key}">${labels[key]}</label>
        <button type="button" class="btn text small" data-action="copy" data-id="${key}">${icon('copy')} Копировать</button>
      </div>
      <div class="post-versions">
        <div class="field post-comparison-only">
          <div class="post-version-heading"><span class="label" id="post-saved-${key}">Сохранённый текст</span></div>
          <div class="post-version-text post-saved-text" data-diff-before role="group" aria-labelledby="post-saved-${key}" tabindex="0"></div>
        </div>
        <div class="field">
          <div class="post-version-heading post-comparison-only"><label class="label" for="post-${key}">Новая версия</label></div>
          <div class="post-version-editor">
            <div class="post-version-text post-comparison-only" data-diff-after aria-hidden="true"></div>
            <textarea id="post-${key}" name="${key}" rows="6" maxlength="10000" required>${savedText}</textarea>
          </div>
        </div>
      </div>
    </div>`;
  }).join('');
  dialog.innerHTML = `<form id="post-form" data-id="${post.id}" data-revision="${post.revision}"><header class="dialog-head"><h2 class="section-title" id="dialog-title">${safe(post.title)}</h2>${closeButton()}</header>
    <div class="post-mode" role="group" aria-label="Режим просмотра материала">
      <button type="button" class="btn small" data-post-mode="edit">Редактор</button>
      <button type="button" class="btn small" data-post-mode="preview">Предпросмотр</button>
    </div>
    <section class="dialog-body social-preview" data-social-preview hidden>
      <label class="field"><span>Площадка</span><select data-preview-channel>${state.batch.channels.map(key=>`<option value="${key}">${labels[key]}</option>`).join('')}</select></label>
      <div data-social-card></div><p class="hint" role="status" data-preview-hint></p>
    </section><div class="dialog-body" data-post-editor>
    <div class="notice regeneration-preview" data-regeneration-preview hidden>
      <p role="status">Предпросмотр новой версии. Нажмите «Сохранить текст», чтобы применить её.</p>
      <button type="button" class="btn small" data-action="restore-regeneration">Вернуть прежний текст</button>
    </div>
    <ul class="post-diff-legend post-comparison-only" aria-label="Обозначения отличий">
      <li><ins>Добавлено</ins></li>
      <li><del>Удалено</del></li>
      <li><mark>Заменено</mark></li>
    </ul>${fields}
    <details class="import" data-review><summary>Проверка текста</summary>
      <div class="import-body"><p class="hint">Сверка с последней тысячей материалов проекта и редакторские замечания ИИ к сохранённому тексту.</p>
      <label class="field"><span>Текст для проверки</span><select data-review-channel>${state.batch.channels.map(key=>`<option value="${key}">${labels[key]}</option>`).join('')}</select></label>
      <div><button type="button" class="btn small" data-review-run>Проверить текст</button></div><div aria-live="polite" data-review-output></div></div></details>
    <section class="post-media" aria-label="Изображение для поста">
      <div data-image-preview>${postImagePreview(post)}</div>
      ${state.zaiImagesEnabled || state.batch.project_id === state.pilotProjectId ? `<details class="import" data-image-generator="${state.batch.project_id === state.pilotProjectId ? 'studio' : 'zai'}">
        <summary>Создать изображение по описанию</summary>
        <div class="import-body">
          <label class="field"><span>Что изобразить?</span><textarea data-image-prompt rows="3" maxlength="650" placeholder="Например, смартфон на светлом столе, вид сверху, мягкий дневной свет"></textarea></label>
          <div><button type="button" class="btn" data-action="generate-image">${icon('spark')} Создать изображение</button></div>
          <p class="hint" data-image-status role="status"></p>
          <div data-image-candidate></div>
        </div></details>` : ''}
      <label class="field"><span>Изображение для поста</span><input name="image" type="file" accept="image/jpeg,image/png"></label>
      <p class="hint">JPG или PNG до 4 МБ. Картинка общая для всех выбранных площадок.</p>
      <div><button type="button" class="btn small" data-action="save-image">${icon('upload')} Прикрепить изображение</button></div>
    </section>
    <label class="field"><span>Уточнение для новой версии</span><input name="note" maxlength="1000" placeholder="Например: сократи текст и добавь пример" ${!canGenerate(state.batch) ? 'disabled' : ''}></label><p class="error" role="alert" data-error hidden></p></div><footer class="dialog-foot"><button class="btn" type="button" data-action="regenerate" ${!canGenerate(state.batch) ? 'disabled' : ''}>${icon('spark')} Перегенерировать</button><button class="btn primary" type="submit">Сохранить текст</button></footer></form>`;
  const form = $('#post-form',dialog);
  const reviewOutput=$('[data-review-output]',form);
  const reviewChannel=$('[data-review-channel]',form);
  reviewChannel.addEventListener('change',()=>{reviewOutput.textContent='';});
  $('[data-review-run]',form).addEventListener('click', async event=>{
    const button=event.currentTarget;
    const channel=reviewChannel.value;
    if (form.elements[channel].value !== post.content[channel]) {
      reviewOutput.textContent='Сохраните изменения перед проверкой.';
      return;
    }
    button.disabled=reviewChannel.disabled=true;
    reviewOutput.textContent='Проверяем сохранённую версию…';
    try {
      const result=await api(`/posts/${post.id}/review`,'POST',{channel,revision:post.revision});
      const examples=result.examples.map(item=>`<li>«${safe(item.quote)}» — ${safe(item.title)}</li>`).join('');
      const notes=(result.notes || []).map(item=>`<li>«${safe(item.quote)}» — ${safe(item.advice)}</li>`).join('');
      reviewOutput.innerHTML=`<p><strong>Сверка с материалами проекта</strong></p><p>Материалов для сравнения: ${result.compared}. ${examples?'Совпавшие фрагменты из шести и более слов:':'Совпадений из шести слов подряд нет.'}</p>${examples?`<ul>${examples}</ul>`:''}<p><strong>Редактор ИИ</strong></p>${notes?`<ul>${notes}</ul>`:`<p>${result.notes?'Замечаний к формулировкам нет.':'Редактор недоступен. Повторите проверку позже.'}</p>`}`;
    } catch (error) {reviewOutput.textContent=error.message;}
    finally {button.disabled=reviewChannel.disabled=false;}
  });
  for (const button of form.querySelectorAll('[data-post-mode]')) {
    button.addEventListener('click',() => showPostMode(form,button.dataset.postMode === 'preview'));
  }
  $('[data-preview-channel]',form).addEventListener('change',() => renderSocialPreview(form));
  showPostMode(form,preview);
  dialog.showModal();
  const generator = $('[data-image-generator]',dialog);
  if (generator) generator.addEventListener('toggle',() => {
    if (generator.open) void refreshImage(generator.closest('form'));
  });
}

async function refreshImage(form, start = false) {
  const section = $('[data-image-generator]',form);
  const prompt = $('[data-image-prompt]',section);
  const button = $('[data-action="generate-image"]',section);
  const status = $('[data-image-status]',section);
  const candidate = $('[data-image-candidate]',section);
  if (start && !prompt.value.trim()) {
    status.textContent = 'Введите описание изображения.';
    prompt.focus();
    return;
  }
  const serial = (form.imageRequest || 0) + 1;
  form.imageRequest = serial;
  clearTimeout(form.imageTimer);
  const active = () => form.isConnected && dialog.open && form.imageRequest === serial;
  const path = `/posts/${form.dataset.id}/image-generation`;
  button.disabled = true;
  try {
    const job = start ? await api(path,'POST',{prompt:prompt.value.trim(), revision:Number(form.dataset.revision)}) : await api(path);
    if (!active()) return;
    if (!prompt.value && job.prompt) prompt.value = job.prompt;
    const pending = job.state === 'waiting' || job.state === 'working';
    button.disabled = pending;
    prompt.readOnly = pending;
    candidate.replaceChildren();
    if (job.state === 'done') {
      status.textContent = 'Предпросмотр готов. Прикрепите изображение, если оно подходит.';
      candidate.innerHTML = `<img class="post-image-preview" src="${apiBase}${path}?preview=${encodeURIComponent(job.id)}" alt="Предпросмотр созданного изображения">
        <div><button type="button" class="btn small" data-action="attach-generated-image" data-id="${safe(job.id)}">Прикрепить к посту</button></div>`;
    } else if (pending) {
      if (section.dataset.imageGenerator === 'zai') {
        status.textContent = 'Z.AI создаёт изображение. Можно закрыть редактор и вернуться к посту позже.';
      } else {
        status.textContent = job.state === 'waiting' ? 'В очереди. Генерация начнётся, когда компьютер студии будет доступен.' : 'Компьютер студии создаёт изображение. Можно закрыть редактор.';
      }
      if (section.open) form.imageTimer = setTimeout(() => { if (active() && section.open) void refreshImage(form); },2500);
    } else {
      status.textContent = job.error || '';
    }
  } catch (error) {
    if (active()) {
      status.textContent = error.message;
      button.disabled = false;
      prompt.readOnly = false;
    }
  }
}

function postImagePreview(post) {
  if (!post.hasImage) return '';
  const src = `${apiBase}/posts/${post.id}/image?revision=${post.revision}`;
  return `<img class="post-image-preview" src="${src}" alt="Прикреплённое изображение"><div class="publication-info">
    <a class="btn small" href="${src}" download>${icon('download')} Скачать</a>
    <button type="button" class="btn text small" data-action="remove-image">Удалить изображение</button></div>`;
}

async function changePostImage(button, remove, candidate) {
  const form = button.form;
  const file = form.elements.image.files[0];
  clearError(form);
  if (!remove && !candidate && (!file || !['image/jpeg', 'image/png'].includes(file.type) || file.size > 4 * 1024 * 1024)) {
    showError(form, 'Выберите JPG или PNG размером до 4 МБ.');
    return;
  }
  const enabled = Array.from(form.querySelectorAll('button:not(:disabled)'));
  enabled.forEach((control) => { control.disabled = true; });
  try {
    const query = new URLSearchParams({revision:form.dataset.revision});
    if (candidate) query.set('candidate',candidate);
    const updated = await api(`/posts/${form.dataset.id}/image?${query}`, remove ? 'DELETE' : 'PUT', remove || candidate ? undefined : file);
    if (form.isConnected) {
      form.dataset.revision = updated.revision;
      form.elements.image.value = '';
      $('[data-image-preview]', form).innerHTML = postImagePreview(updated);
      renderSocialPreview(form);
      if ($('[data-image-generator]',form)?.open) void refreshImage(form);
      $('[data-action="save-image"]', form).focus();
    }
    if (state.batch?.id === updated.batch_id) updatePost(updated);
    notify(remove ? 'Изображение удалено.' : 'Изображение прикреплено.');
  } catch (error) {
    if (form.isConnected) showError(form, error);
  } finally {
    enabled.forEach((control) => { control.disabled = false; });
  }
}

function parseTopicFile(text) {
  const header = text.split(/\r?\n/, 1)[0].replace(/"(?:[^"]|"")*"/g, '');
  const separator = ['\t', ';', ','].sort((a, b) => header.split(b).length - header.split(a).length)[0];
  const topics = [];
  let value = '';
  let first = true;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && (quoted || !value || !first)) {
      if (quoted && text[i + 1] === '"') {
        if (first) value += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && ch === '\n') {
      if (value.trim()) topics.push(value.trim().replace(/\s+/g, ' '));
      value = '';
      first = true;
    } else if (!quoted && ch === separator) first = false;
    else if (first && ch !== '\r') value += ch;
  }
  if (quoted) throw new Error('В CSV есть незакрытая кавычка. Проверьте файл.');
  if (value.trim()) topics.push(value.trim().replace(/\s+/g, ' '));
  if (/^(тема|темы|заголовок|название|topic|title)$/i.test(topics[0] || '')) topics.shift();
  return topics;
}

workspace.addEventListener('input', (event) => {
  const input = event.target;
  if (input.form?.id === 'plan-form') {
    const draft = optionDraft();
    if (input.name === 'channel') draft.channels = new FormData(input.form).getAll('channel');
    else if (Object.hasOwn(draft, input.name)) draft[input.name] = input.value;
  }
  if (input.name === 'title' && input.form?.id === 'start-form') {
    const topic = state.plans.get(state.batch.id)[Number(input.dataset.index)];
    topic.title = input.value;
    topic.duplicate = '';
    input.closest('label').querySelector('.duplicate')?.remove();
    input.removeAttribute('aria-describedby');
  }
});

workspace.addEventListener('toggle', (event) => {
  if (event.target.matches('.import')) optionDraft().open = event.target.open;
}, true);

workspace.addEventListener('change', async (event) => {
  if (event.target.id !== 'topic-file') return;
  const file = event.target.files?.[0];
  const form = event.target.form;
  if (!file) return;
  try {
    if (file.size > 70_000) throw new Error('Выберите CSV до 70 КБ.');
    const bytes = await file.arrayBuffer();
    if (!form.isConnected) return;
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder('windows-1251').decode(bytes); }
    const themes = /\.txt$/i.test(file.name) ? text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : parseTopicFile(text);
    if (!themes.length || themes.length > 30 || themes.some((line) => line.length > 180)) throw new Error('В файле должно быть от 1 до 30 тем длиной до 180 символов.');
    const draft = optionDraft();
    draft.topics = themes.join('\n');
    draft.count = String(Math.max(themes.length, Number(draft.count) || 0));
    form.elements.topics.value = draft.topics;
    form.elements.count.value = draft.count;
    clearError(form);
    notify(`Загружено тем: ${themes.length}`);
  } catch (error) {
    showError(form, error);
  } finally {
    event.target.value = '';
  }
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (form.matches('[data-seo-form]')) return;
  event.preventDefault();
  clearError(form);
  const button = event.submitter;
  if (button?.disabled) return;
  if (button) button.disabled = true;
  const values = new FormData(form);
  const key = state.key;
  try {
    if (form.id === 'tariff-form') {
      const {project, month, revision} = form.dataset;
      await api(`/projects/${project}/tariff`, 'PUT', {
        month, revision:Number(revision), base:Number(values.get('base')),
        additional:Number(values.get('additional')), imageLimit:Number(values.get('imageLimit')), budgetRub:Number(values.get('budgetRub')),
      });
      if (form.isConnected) dialog.close();
      notify('Тариф проекта сохранён.');
    }
    if (form.id === 'material-form' || form.id === 'material-photo-form') {
      const { project, id } = form.dataset;
      const path = materialsPath(project, id);
      if (form.id === 'material-photo-form') {
        await api(path + '/image', 'PUT', values.get('image'));
      } else {
        await api(path, id ? 'PUT' : 'POST', Object.fromEntries(values));
      }
      if (form.isConnected) dialog.close();
      if (key === state.key) await refreshMaterials(key);
      notify('Материал сохранён.');
    }
    if (form.id === 'material-package-form') {
      const { project, id } = form.dataset;
      const batch = await api(materialsPath(project, id) + '/package', 'POST', { channels: values.getAll('channel') });
      if (form.isConnected) dialog.close();
      if (key === state.key) {
        state.batch = batch;
        navigate('batch');
      } else notify('План сохранён в истории проекта.');
    }
    if (form.id === 'plan-form') {
      const batch = await api('/plans', 'POST', { projectId: state.projectId, brief: values.get('brief'), topics: values.get('topics').split(/\r?\n/).map((line) => line.trim()).filter(Boolean), count: Number(values.get('count')), channels: values.getAll('channel') });
      if (key === state.key) {
        state.batch = batch;
        navigate('batch');
      } else notify('План сохранён в истории проекта.');
    }
    if (form.id === 'start-form') {
      const batch = await api(`/batches/${state.batch.id}/start`, 'POST', { topics: values.getAll('title') });
      state.plans.delete(batch.id);
      if (key === state.key) {
        state.batch = batch;
        navigate('batch');
      } else notify('Пакет поставлен в очередь.');
    }
    if (form.id === 'project-form') {
      const id = form.dataset.id;
      const previousZone = projectZone();
      const saved = await api(id ? `/projects/${id}` : '/projects', id ? 'PUT' : 'POST', Object.fromEntries(values));
      const index = state.projects.findIndex((project) => project.id === saved.id);
      if (index === -1) state.projects.push(saved);
      else state.projects[index] = saved;
      if (form.isConnected) dialog.close();
      if (!id) {
        state.projectId = saved.id;
        state.calendarMonth = currentMonth();
        localStorage.setItem(projectPreference, saved.id);
        state.batches = [];
        navigate('new');
      } else if (state.view === 'calendar') {
        if (state.calendarMonth === currentMonth(previousZone)) state.calendarMonth = currentMonth();
        navigate('calendar', false);
      } else render();
      notify('Проект сохранён.');
    }
    if (form.id === 'post-form') {
      if (!$('[data-social-preview]',form).hidden) return;
      const content = Object.fromEntries(Object.keys(labels).filter((key) => values.has(key)).map((key) => [key, values.get(key)]));
      const post = await api(`/posts/${form.dataset.id}`, 'PUT', { revision: Number(form.dataset.revision), content });
      if (state.batch?.id === post.batch_id) updatePost(post);
      if (form.isConnected) dialog.close();
      notify('Текст сохранён.');
    }
    if (form.id === 'schedule-form') {
      const dates = Object.fromEntries([...values].filter(([, dateTime]) => dateTime));
      const automatic = Array.from(form.querySelectorAll('[data-automatic]:checked'), (input) => input.value);
      const manual = Object.fromEntries(Array.from(form.querySelectorAll('[data-manual]:checked'), (input) =>
        [input.value, $('[data-manual-url]', input.closest('.schedule-channel')).value.trim()]));
      await api(`/posts/${form.dataset.id}/schedule`, 'PUT', { dates, automatic, manual, timeZone: form.dataset.timeZone, revision: Number(form.dataset.revision) });
      if (form.isConnected) dialog.close();
      if (state.view === 'calendar') void refreshCalendar(state.key);
      notify('Расписание сохранено.');
    }
    if (form.id === 'batch-schedule-form') {
      const rules = batchScheduleRules(form);
      const timeZone = form.dataset.timeZone;
      const path = `/batches/${form.dataset.id}/schedule`;
      const apply = $('[value="apply"]', form);
      if (button?.value === 'apply') {
        const preview = planPreviews.get(form);
        try {
          const saved = await api(path, 'PUT', { rules, timeZone, token: preview?.token });
          if (form.isConnected) dialog.close();
          notify(`Расписание пакета сохранено. Новых дат: ${saved.entries.length}.`);
        } finally {
          planPreviews.delete(form);
        }
      } else {
        apply.disabled = true;
        planPreviews.delete(form);
        const region = $('[data-batch-preview]', form);
        region.hidden = true;
        const preview = await api(path + '/preview', 'POST', { rules, timeZone });
        if (form.isConnected && JSON.stringify(rules) === JSON.stringify(batchScheduleRules(form))) {
          planPreviews.set(form, preview);
          region.innerHTML = batchPreviewMarkup(preview);
          region.hidden = false;
          apply.disabled = !preview.entries.length;
          region.scrollIntoView({ block: 'nearest' });
        }
      }
    }
    if (form.id === 'connection-form') {
      const { id, project } = form.dataset;
      const settings = await api(`/projects/${project}/connections/${id}`, 'PUT', Object.fromEntries(values));
      if (form.isConnected) {
        connectionSettings = settings;
        connectionsDialog(project, settings);
      }
      notify('Подключение сохранено.');
    }
    if (form.id === 'client-form') {
      const id = form.dataset.id;
      const details = { name: values.get('name'), projectIds: values.getAll('projectIds') };
      if (id) {
        const client = await api(`/clients/${id}`, 'PUT', { ...details, enabled: values.has('enabled') });
        rememberClient(client);
        if (form.isConnected) dialog.close();
        notify('Доступ сохранён.');
      } else {
        const issued = await api('/clients', 'POST', { ...details, login: values.get('login') });
        rememberClient(issued.client);
        if (!dialog.open) dialog.showModal();
        issuedAccess(issued);
      }
    }
    if (form.id === 'reset-client-form') {
      const issued = await api(`/clients/${form.dataset.id}/reset`, 'POST', {});
      if (!dialog.open) dialog.showModal();
      issuedAccess(issued);
    }
  } catch (error) {
    if (form.isConnected) showError(form, error);
    else notify(error.message);
  } finally {
    if (button) button.disabled = button.value === 'apply' && !planPreviews.has(form);
  }
});

function updatePost(post) {
  const index = state.batch.posts.findIndex((item) => item.id === post.id);
  if (index !== -1) state.batch.posts[index] = post;
}

async function regenerate(button) {
  const form = button.form;
  clearError(form);
  const fields = Array.from(form.querySelectorAll('textarea[name]'));
  const controls = Array.from(form.querySelectorAll('button:not(:disabled)'))
    .filter((control) => control.type === 'submit' || ['regenerate', 'restore-regeneration', 'save-image', 'remove-image'].includes(control.dataset.action));
  controls.forEach((control) => { control.disabled = true; });
  fields.forEach((field) => { field.readOnly = true; });
  try {
    const route = `/posts/${form.dataset.id}/regenerate/preview`;
    const input = { revision: Number(form.dataset.revision), note: form.elements.note.value };
    const drafts = Object.fromEntries(fields.map(field => [field.name,field.value]));
    let version = await api(route, 'POST', {...input,drafts});
    if (version.pending) notify('Новая версия в очереди компьютера студии.');
    while (version.pending && form.isConnected) {
      await new Promise(resolve => setTimeout(resolve, 2500));
      if (!form.isConnected) return;
      version = await api(route, 'POST', {...input, pending:version.pending});
    }
    const { content } = version;
    if (form.isConnected) {
      if (fields.every(field => content[field.name]?.trim() === drafts[field.name].trim())) {
        throw new Error('Модель повторила текущий текст. Уточните, что изменить, и повторите генерацию.');
      }
      if (!originalEditorTexts.has(form)) originalEditorTexts.set(form, fields.map((field) => [field, field.value]));
      form.setAttribute('data-comparing', '');
      for (const field of fields) {
        field.value = content[field.name];
        field.scrollTop = 0;
        renderPostDiff(field);
      }
      const notice = $('[data-regeneration-preview]', form);
      notice.hidden = false;
      renderSocialPreview(form);
      notice.scrollIntoView({ block: 'nearest' });
    }
  } catch (error) {
    if (form.isConnected) showError(form, error);
  } finally {
    controls.forEach((control) => { control.disabled = false; });
    fields.forEach((field) => { field.readOnly = false; });
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const { action, id, index } = button.dataset;
  try {
    if (action.startsWith('seo-')) return void await seo?.click(action, button, event);
    if (['new', 'history', 'calendar', 'materials'].includes(action)) navigate(action);
    if (action === 'refresh-materials') await refreshMaterials(state.key);
    if (action === 'add-material') materialDialog();
    if (action === 'edit-material') materialDialog(state.materials.find((item) => item.id === id));
    if (action === 'material-photo') materialPhotoDialog(state.materials.find((item) => item.id === id));
    if (action === 'material-package') materialPackageDialog(state.materials.find((item) => item.id === id));
    if (action === 'delete-material' || action === 'delete-material-photo') {
      const form = button.form;
      const photo = action === 'delete-material-photo';
      if (!photo && !window.confirm('Удалить материал из библиотеки?')) return;
      const key = state.key;
      button.disabled = true;
      try {
        await api(materialsPath(form.dataset.project, form.dataset.id) + (photo ? '/image' : ''), 'DELETE');
        if (form.isConnected) dialog.close();
        if (key === state.key) await refreshMaterials(key);
        notify(photo ? 'Фото удалено.' : 'Материал удалён.');
      } catch (error) {
        if (form.isConnected) showError(form, error);
      } finally {
        button.disabled = false;
      }
    }
    if (action === 'calendar-prev' || action === 'calendar-next' || action === 'calendar-today') {
      if (action === 'calendar-today') state.calendarMonth = currentMonth();
      else {
        const month = new Date(`${state.calendarMonth}-15T12:00:00Z`);
        month.setUTCMonth(month.getUTCMonth() + (action === 'calendar-prev' ? -1 : 1));
        state.calendarMonth = month.toISOString().slice(0, 7);
      }
      navigate('calendar', false);
      $(`[data-action="${action}"]`, workspace)?.focus();
    }
    if (action === 'calendar-retry') void refreshCalendar(state.key);
    if (action === 'connections') {
      const key = state.key;
      const project = state.projectId;
      const settings = await api(`/projects/${project}/connections`);
      if (key === state.key && !dialog.open) {
        connectionSettings = settings;
        connectionsDialog(project, settings);
      }
    }
    if (action === 'edit-connection') {
      const project = button.closest('[data-project-connections]').dataset.projectConnections;
      connectionForm(project, id, connectionSettings.connections[id]);
    }
    if (action === 'back-connections') connectionsDialog(button.form.dataset.project, connectionSettings);
    if (action === 'check-social') {
      const form = button.form;
      const result = $('[data-connection-check]', form);
      const { id: kind, project } = form.dataset;
      clearError(form);
      result.hidden = true;
      button.disabled = true;
      try {
        const check = await api(`/projects/${project}/connections/${kind}/check`, 'POST');
        if (form.isConnected) {
          result.textContent = check.message;
          result.hidden = false;
        }
      } catch (error) {
        if (form.isConnected) showError(form, error);
      } finally {
        button.disabled = false;
      }
    }
    if (action === 'disconnect-social') {
      const form = button.form;
      const { id: kind, project } = form.dataset;
      button.disabled = true;
      try {
        const settings = await api(`/projects/${project}/connections/${kind}`, 'DELETE');
        if (form.isConnected) {
          connectionSettings = settings;
          connectionsDialog(project, settings);
        }
        notify('Подключение отключено.');
      } catch (error) {
        if (form.isConnected) showError(form, error);
      } finally {
        button.disabled = false;
      }
    }
    if (action === 'clients') {
      const key = state.key;
      const entries = await api('/clients');
      if (key === state.key) {
        state.clients = entries;
        navigate('clients');
      }
    }
    if (action === 'add-client') clientDialog();
    if (action === 'edit-client' || action === 'reset-client') {
      const client = state.clients.find((entry) => entry.id === id);
      if (client) {
        if (action === 'edit-client') clientDialog(client);
        else resetClientDialog(client);
      }
    }
    if (action === 'copy-access') {
      const url = $('[data-issued-url]', dialog).href;
      const login = $('[data-issued-login]', dialog).value;
      const password = $('[data-issued-password]', dialog).value;
      await navigator.clipboard.writeText(`Амплитуда · Соцсети\n${url}\nЛогин: ${login}\nПароль: ${password}`);
      notify('Данные для входа скопированы.');
    }
    if (action === 'logout') {
      button.disabled = true;
      try {
        await api('/logout', 'POST', {});
        location.replace('/client/');
      } finally {
        button.disabled = false;
      }
    }
    if (action === 'select-project' && state.projectId !== id) {
      state.projectId = id;
      state.calendarMonth = currentMonth();
      localStorage.setItem(projectPreference, id);
      state.batches = [];
      seo?.projectChanged();
      navigate(['calendar', 'materials'].includes(state.view) || isSeoView(state.view) ? state.view : 'new');
    }
    if (action === 'add-project') projectDialog();
    if (action === 'edit-project') projectDialog(currentProject());
    if (action === 'tariff') {
      const project = currentProject();
      const tariff = await api(`/projects/${project.id}/tariff`);
      if (currentProject()?.id === project.id && !dialog.open) tariffDialog(project, tariff);
    }
    if (action === 'batch') await openBatch(id);
    if (action === 'close') dialog.close();
    if (action === 'upload') $('#topic-file').click();
    if (action === 'add-topic' || action === 'remove-topic') {
      const plan = state.plans.get(state.batch.id);
      if (action === 'add-topic') plan.push({ title: '', duplicate: '' });
      else plan.splice(Number(index), 1);
      render();
      const focusIndex = action === 'add-topic' ? plan.length - 1 : Math.min(Number(index), plan.length - 1);
      $(`input[data-index="${focusIndex}"]`, workspace)?.focus();
    }
    if (action === 'retry') {
      const key = state.key;
      button.disabled = true;
      try {
        const batch = await api(`/batches/${state.batch.id}/retry`, 'POST', {});
        if (key === state.key) { state.batch = batch; render(); }
      } finally { button.disabled = false; }
    }
    if (action === 'edit-post' || action === 'preview-post') postDialog(state.batch.posts.find((post) => post.id === id),action === 'preview-post');
    if (action === 'batch-schedule') {
      const key = state.key;
      const batch = state.batch;
      button.disabled = true;
      try {
        const settings = await api(`/batches/${batch.id}/schedule`);
        if (key === state.key && !dialog.open) batchScheduleDialog(batch, settings);
      } finally {
        button.disabled = false;
      }
    }
    if (action === 'save-image' || action === 'remove-image') await changePostImage(button, action === 'remove-image');
    if (action === 'generate-image') await refreshImage(button.form,true);
    if (action === 'attach-generated-image') await changePostImage(button,false,button.dataset.id);
    if (action === 'schedule-post') {
      const key = state.key;
      button.disabled = true;
      try {
        const post = await api(`/posts/${id}/schedule`);
        if (key === state.key && !dialog.open) scheduleDialog(post);
      } finally {
        button.disabled = false;
      }
    }
    if (action === 'clear-scheduled-date') {
      const input = button.form.elements[id];
      input.value = '';
      const automatic = $(`[data-automatic][value="${id}"]`, button.form);
      if (automatic) automatic.checked = false;
      input.focus();
    }
    if (action === 'resolve-publication') {
      const form = button.form;
      const link = id === 'dzen' ? $('[data-dzen-confirm-link]', button.closest('.schedule-channel')) : null;
      if (link && !link.reportValidity()) return;
      button.disabled = true;
      try {
        const post = await api(`/posts/${form.dataset.id}/schedule`, 'POST', { channel: id, published: button.dataset.published === 'true', ...(link ? { url: link.value.trim() } : {}) });
        if (form.isConnected && dialog.open) scheduleDialog(post);
        if (state.view === 'calendar') void refreshCalendar(state.key);
        notify('Статус публикации сохранён.');
      } catch (error) {
        if (form.isConnected) showError(form, error);
      } finally {
        button.disabled = false;
      }
    }
    if (action === 'copy') {
      const title = $('#dialog-title').textContent;
      await navigator.clipboard.writeText(`${title}\n\n${button.form.elements[id].value}`);
      notify('Публикация скопирована.');
    }
    if (action === 'regenerate') await regenerate(button);
    if (action === 'restore-regeneration') {
      const form = button.form;
      const previous = originalEditorTexts.get(form) || [];
      for (const [field, value] of previous) field.value = value;
      originalEditorTexts.delete(form);
      form.removeAttribute('data-comparing');
      $('[data-regeneration-preview]', form).hidden = true;
      previous[0]?.[0].focus();
    }
  } catch (error) {
    notify(error.message);
  }
});

async function tick() {
  if (polling || !state.projectId || ['clients', 'calendar', 'materials'].includes(state.view) || isSeoView(state.view)) return;
  polling = true;
  const key = state.key;
  try {
    if (state.view !== 'batch') await refreshList(key);
    else if (busyStatuses.has(state.batch?.status)) {
      const next = await api(`/batches/${state.batch.id}`);
      if (key === state.key && JSON.stringify(next) !== JSON.stringify(state.batch)) {
        const focus = document.activeElement?.dataset.id;
        state.batch = next;
        render();
        if (focus) $(`[data-id="${focus}"]`, workspace)?.focus();
      }
    }
  } catch {
    // A temporary disconnection is retried on the next tick.
  } finally {
    polling = false;
  }
}

// Мобильное меню (≤900 px): выезжающая панель, закрывается после выбора, по Esc и по фону.
const sidebar = $('.sidebar');
const menuToggle = $('.menu-toggle');
function setDrawer(open) {
  if (open) sidebar.setAttribute('data-open', ''); else sidebar.removeAttribute('data-open');
  menuToggle.setAttribute('aria-expanded', String(open));
  if (open) $('#sidebar-content .nav-item.selected, #sidebar-content .nav-item:not([hidden])')?.focus();
}
menuToggle.addEventListener('click', () => setDrawer(!sidebar.hasAttribute('data-open')));
sidebar.addEventListener('click', (event) => {
  if (event.target.closest('[data-drawer-close]') || (sidebar.hasAttribute('data-open') && event.target.closest('#sidebar-content button:not(.icon-button)'))) setDrawer(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && sidebar.hasAttribute('data-open')) { setDrawer(false); menuToggle.focus(); }
});

dialog.addEventListener('close', () => {
  if (!dialog.open) dialog.replaceChildren();
});

try {
  Object.assign(state, await api('/state'));
  state.projectId = state.projects.find((project) => project.id === localStorage.getItem(projectPreference))?.id || state.projects[0]?.id || '';
  state.calendarMonth = currentMonth();
  if (state.hosted || clientPortal) $('.sidebar-foot').lastChild.textContent = clientPortal ? state.clientName : 'Закрытый кабинет';
  $('[data-action="clients"]').hidden = state.role !== 'admin';
  $('[data-action="add-project"]').hidden = state.role !== 'admin';
  if (seo?.views['seo-ai']) $('[data-action="seo-ai"]').hidden = state.role !== 'admin';
  if (seo?.views['seo-feedback']) $('[data-action="seo-feedback"]').hidden = state.role !== 'admin';
  $('[data-action="logout"]').hidden = !clientPortal;
  if (seo && state.role === 'admin') {
    seo.init({ api, safe, icon, notify, navigate, state, workspace, dialog, closeButton, currentProject, refreshAi });
    $('#seo-nav').hidden = false;
    void seo.refreshCount();
  }
  const startView = new URLSearchParams(location.search).get('view');
  navigate(isSeoView(startView) && state.role === 'admin' ? startView : 'new', false, 'replace');
  $('.shell').dataset.ready = '';
  window.addEventListener('popstate', () => {
    if (dialog.open) dialog.close();
    const view = new URLSearchParams(location.search).get('view');
    navigate(isSeoView(view) && state.role === 'admin' ? view : 'new', true, 'none');
  });
  setInterval(tick, 1450);
  setInterval(() => {
    if (state.view === 'calendar' && state.projectId && !document.hidden && !dialog.open && !$('#calendar-agenda')?.contains(document.activeElement)) {
      void refreshCalendar(state.key);
    }
  }, 15_000);
} catch (error) {
  $('.shell').dataset.ready = '';
  workspace.innerHTML = `<p class="error" role="alert">${safe(error.message)}</p>`;
}
