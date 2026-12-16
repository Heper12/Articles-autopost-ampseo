// Вордстат через Yandex Cloud Search API v2 (searchapi.api.cloud.yandex.net/v2/wordstat/*) — частотность (спрос). Необязательный источник.
// Доступ: сервисный аккаунт с ролью search-api.webSearch.user, API-ключ (scope yc.search-api.execute) или IAM-токен, folderId каталога.
import { requestJson, SourceError } from '../util.mjs';

export const wordstatBase = 'https://searchapi.api.cloud.yandex.net/v2/wordstat';
const devicesAllowed = ['DEVICE_ALL', 'DEVICE_DESKTOP', 'DEVICE_PHONE', 'DEVICE_TABLET'];

export function wordstatOptions(settings = {}) {
  const folderId = String(settings.folderId || '').trim();
  if (!/^[a-z0-9]{10,50}$/i.test(folderId)) throw new SourceError('Укажите folderId каталога Yandex Cloud (например b1g…).');
  const regions = String(settings.regions || '').split(/[\s,]+/).filter(Boolean);
  if (regions.some((id) => !/^\d{1,9}$/.test(id))) throw new SourceError('Регионы спроса — ID через запятую, например 225 (Россия).');
  const devices = String(settings.devices || 'DEVICE_ALL').split(/[\s,]+/).filter((item) => devicesAllowed.includes(item));
  return { folderId, regions: regions.slice(0, 100), devices: devices.length ? devices.slice(0, 3) : ['DEVICE_ALL'] };
}

const headers = ({ settings = {}, secret }) => ({
  Authorization: settings.keyType === 'iam' ? `Bearer ${secret}` : `Api-Key ${secret}`,
  'Content-Type': 'application/json; charset=utf-8',
});

async function call(method, connection, body, http) {
  return requestJson(`${wordstatBase}/${method}`, { method: 'POST', timeout: 20_000, http, headers: headers(connection), body: JSON.stringify(body) });
}

export async function wordstatReal(connection, { http, phrases = [] } = {}) {
  const { folderId, regions, devices } = wordstatOptions(connection.settings);
  const demand = new Map();
  for (const phrase of phrases.slice(0, 15)) {
    const data = await call('topRequests', connection, { folderId, phrase: String(phrase).slice(0, 400), numPhrases: '50', ...(regions.length ? { regions } : {}), devices }, http);
    // Числа в ответе — строки (int64).
    for (const row of [...(data.results || []), ...(data.associations || [])]) {
      if (row?.phrase && !demand.has(row.phrase)) demand.set(row.phrase, Number(row.count) || 0);
    }
    if (!demand.has(phrase) && data.totalCount !== undefined) demand.set(phrase, Number(data.totalCount) || 0);
  }
  return { source: 'real', demand: [...demand].map(([q, freq]) => ({ q, freq })) };
}

// Проверка — getRegionsTree (без расхода квоты на фразы).
export async function wordstatCheck(connection, { http } = {}) {
  const { folderId } = wordstatOptions(connection.settings);
  const data = await call('getRegionsTree', connection, { folderId }, http);
  if (!Array.isArray(data.regions)) throw new SourceError('Search API вернул неожиданный ответ.');
  return 'Вордстат (Yandex Search API) доступен.';
}
