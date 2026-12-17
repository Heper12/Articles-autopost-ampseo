// Топвизор — ТОЛЬКО чтение уже собранной истории позиций.
// Запуск проверки позиций платный и запрещён: модуль разрешает лишь методы из списка ниже (баланс — бесплатное чтение).
import { isoDate, requestJson, SourceError } from '../util.mjs';

const allowed = new Set(['get/projects_2/projects', 'get/positions_2/history', 'get/bank_2/info', 'get/bank_2/history']);
export const freshDays = 14;
// Топвизор необязателен: без проверок позиций анализ идёт без них (позиции — из GSC/Вебмастера), публикация не блокируется.
export const noChecksNote = 'В Топвизоре ещё не было проверок позиций — позиции не учитываются. Запустите проверку в Топвизоре сами.';
const emptyResult = () => ({ source: 'empty', empty: true, date: null, fresh: false, positions: [], fallback: noChecksNote });

async function call(method, { settings, secret }, body, http) {
  if (!allowed.has(method)) throw new SourceError('Этот метод Топвизора не разрешён: сервис только читает позиции.');
  const userId = String(settings.userId || '').trim();
  if (!/^\d{1,12}$/.test(userId)) throw new SourceError('Укажите User ID Топвизора.');
  const data = await requestJson(`https://api.topvisor.com/v2/json/${method}`, {
    method: 'POST', timeout: 25_000, http,
    headers: { 'User-Id': userId, Authorization: `bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (data.errors?.length) throw new SourceError(`Топвизор: ${String(data.errors[0].string || 'ошибка запроса').slice(0, 200)}`);
  return data.result;
}

function projectId(settings) {
  const id = String(settings.projectId || '').trim();
  if (!/^\d{1,12}$/.test(id)) throw new SourceError('Укажите ID проекта в Топвизоре.');
  return Number(id);
}

export async function topvisorReal(connection, { http } = {}) {
  const id = projectId(connection.settings);
  const projects = await call('get/projects_2/projects', connection, { filters: [{ name: 'id', operator: 'EQUALS', values: [id] }], show_searchers_and_regions: 1 }, http);
  // Индексы регионов (region.index), а не region_key. Выбранные в настройках — если они есть в проекте, иначе первый.
  const available = (projects?.[0]?.searchers || []).flatMap((searcher) => (searcher.regions || []).map((region) => region.index)).filter((index) => index !== undefined).map(Number);
  if (!available.length) throw new SourceError('В проекте Топвизора нет регионов для чтения позиций.');
  const chosen = String(connection.settings.regionIndexes || '').split(/[\s,]+/).filter(Boolean).map(Number).filter((index) => available.includes(index));
  const regions = chosen.length ? chosen : available.slice(0, 1);
  const result = await call('get/positions_2/history', connection, {
    project_id: id, regions_indexes: regions, date1: isoDate(30), date2: isoDate(0), type_range: 2,
    show_headers: true, positions_fields: ['position', 'relevant_url'],
  }, http);
  const dates = (result?.headers?.dates || []).slice().sort();
  const last = dates.at(-1) || null;
  const hasData = (result?.keywords || []).some((keyword) => Object.values(keyword.positionsData || {}).some((value) => Number(value?.position) > 0));
  if (!last || !hasData) return emptyResult();
  const positions = [];
  // positionsData: ключи «дата:projectId:regionIndex»; при нескольких регионах берём лучшую позицию на последнюю дату.
  for (const keyword of result?.keywords || []) {
    const entries = Object.entries(keyword.positionsData || {}).filter(([key]) => {
      const [date, project, region] = key.split(':');
      return date === last && Number(project) === id && regions.includes(Number(region));
    }).map(([, value]) => value);
    const value = entries.filter((item) => Number(item?.position) > 0).sort((a, b) => Number(a.position) - Number(b.position))[0] || entries[0];
    const position = Number(value?.position);
    positions.push({ q: keyword.name, position: Number.isFinite(position) && position > 0 ? position : null, url: value?.relevant_url || '', date: last });
  }
  const fresh = Boolean(last) && Date.now() - Date.parse(last) < freshDays * 86_400_000;
  return { source: 'real', date: last, fresh, positions };
}

export async function topvisorCheck(connection, { http } = {}) {
  const id = projectId(connection.settings);
  const projects = await call('get/projects_2/projects', connection, { filters: [{ name: 'id', operator: 'EQUALS', values: [id] }] }, http);
  if (!projects?.length) throw new SourceError('Проект Топвизора не найден.');
  const state = await topvisorReal(connection, { http }).catch(() => null);
  if (!state || state.empty) return `Проект Топвизора доступен. ${noChecksNote}`;
  return 'Проект Топвизора доступен (только чтение позиций).';
}

// Список проектов с поисковиками и регионами — для выбора в настройках (только чтение).
export async function topvisorProjects(connection, { http } = {}) {
  const projects = await call('get/projects_2/projects', connection, { show_searchers_and_regions: 1, fields: ['id', 'name', 'site'] }, http);
  return (projects || []).map((project) => ({
    id: Number(project.id), name: String(project.name || project.site || project.id), site: String(project.site || ''),
    regions: (project.searchers || []).flatMap((searcher) => (searcher.regions || []).filter((region) => region.index !== undefined).map((region) => ({
      index: Number(region.index), name: String(region.name || region.areaName || region.key || region.index), searcher: String(searcher.name || searcher.key || ''),
      device: region.device ?? null, lang: region.lang || '',
    }))),
  }));
}

// Баланс аккаунта (бесплатное чтение). get/bank_2/info у одиночных аккаунтов часто пустой — тогда сумма операций из get/bank_2/history.
export async function topvisorBalance(connection, { http } = {}) {
  const info = await call('get/bank_2/info', connection, {}, http).catch(() => null);
  const row = Array.isArray(info) ? info[0] : info;
  const direct = Number(row?.balance ?? row?.money);
  if (row && Number.isFinite(direct)) {
    return { balance: Math.round(direct * 100) / 100, tariff: String(row.tariff || row.tariff_name || row.plan || ''), source: 'info' };
  }
  let total = 0;
  let count = 0;
  let last = null;
  for (let page = 0; page < 10; page += 1) {
    const rows = await call('get/bank_2/history', connection, { fields: ['date', 'sum'], orders: [{ name: 'date', direction: 'DESC' }], limit: 5000, offset: page * 5000 }, http);
    const list = Array.isArray(rows) ? rows : [];
    for (const item of list) { total += Number(item.sum) || 0; count += 1; last ||= item.date || null; }
    if (list.length < 5000) break;
  }
  return { balance: Math.round(total * 100) / 100, operations: count, lastOperation: last, tariff: '', source: 'history', note: 'Баланс посчитан по истории операций Топвизора.' };
}
