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
  const [popular, summary, backlinks] = await Promise.all([
    requestJson(`${host}/search-queries/popular?${params}`, { headers, timeout: 20_000, http }),
    requestJson(`${host}/summary`, { headers, timeout: 15_000, http }).catch(() => ({})),
    externalLinks(host, headers, http).catch(() => null),
  ]);
  return {
    source: 'real',
    indexed: summary.searchable_pages_count ?? null,
    backlinks,
    queries: (popular.queries || []).map((row) => ({
      q: row.query_text, shows: row.indicators?.TOTAL_SHOWS ?? 0, clicks: row.indicators?.TOTAL_CLICKS ?? 0,
      position: row.indicators?.AVG_SHOW_POSITION ? Math.round(row.indicators.AVG_SHOW_POSITION * 10) / 10 : null,
    })),
  };
}

// Ссылочный профиль: внешние ссылки на сайт (выборка до 500 и история общего числа) → домены-доноры.
export async function externalLinks(host, headers, http) {
  const [samples, history] = await Promise.all([
    requestJson(`${host}/links/external/samples?limit=100&offset=0`, { headers, timeout: 20_000, http }),
    requestJson(`${host}/links/external/history?indicator=LINKS_TOTAL_COUNT`, { headers, timeout: 15_000, http }).catch(() => ({})),
  ]);
  let links = samples.links || [];
  for (let offset = 100; offset < Math.min(500, samples.count || 0); offset += 100) {
    const more = await requestJson(`${host}/links/external/samples?limit=100&offset=${offset}`, { headers, timeout: 20_000, http }).catch(() => null);
    if (!more?.links?.length) break;
    links = links.concat(more.links);
  }
  return backlinkSummary({ count: samples.count ?? links.length, links, history: history.indicators?.LINKS_TOTAL_COUNT || [] });
}
export function backlinkSummary({ count, links, history = [] }) {
  const domains = new Map();
  for (const link of links) {
    const host = URL.parse(link.source_url || '')?.hostname?.replace(/^www\./, '') || '';
    if (!host) continue;
    const item = domains.get(host) || { domain: host, links: 0, lastSeen: '', example: link.source_url, target: link.destination_url || '' };
    item.links += 1;
    const seen = String(link.source_last_access_date || link.discovery_date || '').slice(0, 10);
    if (seen > item.lastSeen) item.lastSeen = seen;
    domains.set(host, item);
  }
  const points = history.map((point) => ({ date: String(point.date || '').slice(0, 10), value: Number(point.value) || 0 })).filter((point) => point.date).slice(-12);
  return { total: Number(count) || 0, sampled: links.length, domains: [...domains.values()].sort((a, b) => b.links - a.links).slice(0, 100), history: points };
}

export async function webmasterCheck({ settings, secret }, { http } = {}) {
  const headers = { Authorization: `OAuth ${secret}` };
  const host = await ids(settings, headers, http);
  await requestJson(`${host}/summary`, { headers, timeout: 15_000, http });
  return 'Сайт в Вебмастере доступен.';
}
