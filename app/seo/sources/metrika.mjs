// Яндекс Метрика — только чтение (stat API). Никаких изменений счётчиков и целей.
import { isoDate, requestJson, SourceError } from '../util.mjs';

const base = 'https://api-metrika.yandex.net/stat/v1/data';

function query(counterId, extra) {
  return new URLSearchParams({ ids: String(counterId), date1: isoDate(30), date2: isoDate(1), accuracy: 'full', ...extra });
}

export async function metrikaReal({ settings, secret }, { http } = {}) {
  const counterId = String(settings.counterId || '').trim();
  if (!/^\d{3,12}$/.test(counterId)) throw new SourceError('Укажите номер счётчика Метрики.');
  const headers = { Authorization: `OAuth ${secret}` };
  const data = await requestJson(`${base}?${query(counterId, {
    metrics: 'ym:s:visits', dimensions: 'ym:s:startURL', filters: "ym:s:trafficSource=='organic'", limit: '200', sort: '-ym:s:visits',
  })}`, { headers, timeout: 20_000, http });
  return {
    source: 'real',
    visits30d: Math.round(data.totals?.[0] ?? 0),
    pages: (data.data || []).map((row) => ({ url: String(row.dimensions?.[0]?.name || ''), visits: Math.round(row.metrics?.[0] ?? 0) })),
  };
}

export async function metrikaCheck({ settings, secret }, { http } = {}) {
  const counterId = String(settings.counterId || '').trim();
  if (!/^\d{3,12}$/.test(counterId)) throw new SourceError('Укажите номер счётчика Метрики.');
  await requestJson(`${base}?${query(counterId, { metrics: 'ym:s:visits', date1: isoDate(2) })}`, { headers: { Authorization: `OAuth ${secret}` }, timeout: 15_000, http });
  return 'Счётчик доступен для чтения.';
}
