// Яндекс Вебмастер API v4: популярные запросы и индексирование (только чтение).
import { isoDate, requestJson, SourceError } from '../util.mjs';

const base = 'https://api.webmaster.yandex.net/v4';

async function ids(settings, headers, http) {
  const hostId = String(settings.hostId || '').trim();
  if (!hostId) throw new SourceError('Укажите hostId сайта в Вебмастере (например, https:example.ru:443).');
  const userId = String(settings.userId || '').trim() || String((await requestJson(`${base}/user`, { headers, timeout: 15_000, http })).user_id || '');
  if (!userId) throw new SourceError('Не удалось определить пользователя Вебмастера.');
  return `${base}/user/${encodeURIComponent(userId)}/hosts/${encodeURIComponent(hostId)}`;
}

export async function webmasterReal({ settings, secret }, { http } = {}) {
  const headers = { Authorization: `OAuth ${secret}` };
  const host = await ids(settings, headers, http);
  const params = new URLSearchParams({ order_by: 'TOTAL_SHOWS', limit: '500', date_from: isoDate(31), date_to: isoDate(3) });
  for (const name of ['TOTAL_SHOWS', 'TOTAL_CLICKS', 'AVG_SHOW_POSITION']) params.append('query_indicator', name);
  const [popular, summary] = await Promise.all([
    requestJson(`${host}/search-queries/popular?${params}`, { headers, timeout: 20_000, http }),
    requestJson(`${host}/summary`, { headers, timeout: 15_000, http }).catch(() => ({})),
  ]);
  return {
    source: 'real',
    indexed: summary.searchable_pages_count ?? null,
    queries: (popular.queries || []).map((row) => ({
      q: row.query_text, shows: row.indicators?.TOTAL_SHOWS ?? 0, clicks: row.indicators?.TOTAL_CLICKS ?? 0,
      position: row.indicators?.AVG_SHOW_POSITION ? Math.round(row.indicators.AVG_SHOW_POSITION * 10) / 10 : null,
    })),
  };
}

export async function webmasterCheck({ settings, secret }, { http } = {}) {
  const headers = { Authorization: `OAuth ${secret}` };
  const host = await ids(settings, headers, http);
  await requestJson(`${host}/summary`, { headers, timeout: 15_000, http });
  return 'Сайт в Вебмастере доступен.';
}
