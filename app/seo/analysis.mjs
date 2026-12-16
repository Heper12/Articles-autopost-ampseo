// Анализ: страницы + запросы + позиции + спрос → кластеры, посадочные, статусы, сводка.
import { capitalize, stems } from './util.mjs';

const key = (q) => String(q || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
// Модификаторы (поисковики, гео, коммерческие хвосты) не определяют тему кластера.
const modifiers = new Set(stems('сайт сайта продвижение раскрутка яндекс yandex google гугл москва екатеринбург екб спб петербург россия цена цены стоимость купить заказать недорого отзывы услуги онлайн бесплатно 2025 2026'));
const round = (value) => value === null || value === undefined ? null : Math.round(value * 10) / 10;

export function pageKind(url, articlesPath = '/blog/') {
  const path = URL.parse(url)?.pathname || '/';
  const section = '/' + articlesPath.replace(/^\/+|\/+$/g, '') + '/';
  if (path === '/' || path === '') return 'home';
  if (path === section || /^\/(blog|stati|articles|news|novosti|uslugi|services?|catalog|katalog)\/?$/i.test(path)) return 'category';
  if (path.startsWith(section) || /^\/(blog|stati|articles|news|novosti|poleznoe)\//i.test(path)) return 'article';
  if (/^\/(uslugi|services?|catalog|katalog|product|tovar)\//i.test(path) || /uslug|service/i.test(path)) return 'service';
  return 'other';
}

// Сходство запросов: смысловые (редкие) основы весят по IDF, «общие для ниши» слова
// (встречаются больше чем в 15% запросов: сайт, продвижение) учитываются только если других нет.
export function similar(a, b, weight = () => 1, generic = () => false) {
  const specificA = a.filter((word) => !generic(word));
  const specificB = b.filter((word) => !generic(word));
  if (!specificA.length || !specificB.length) {
    const setB = new Set(b);
    const inter = a.filter((word) => setB.has(word)).length;
    return inter === Math.min(a.length, b.length) && Math.abs(a.length - b.length) <= 1 && inter > 0;
  }
  const sum = (list) => list.reduce((total, word) => total + weight(word), 0);
  const setB = new Set(specificB);
  const shared = sum(specificA.filter((word) => setB.has(word)));
  return shared > 0 && shared / Math.min(sum(specificA), sum(specificB)) >= 0.35;
}

// Группировка запросов по общим основам слов (жадно, от самых частотных).
export function clusterQueries(queries) {
  const list = queries.map((query) => ({ query, words: stems(query.q) })).filter((item) => item.words.length);
  const df = new Map();
  for (const item of list) for (const word of item.words) df.set(word, (df.get(word) || 0) + 1);
  const weight = (word) => Math.log(1 + (list.length + 1) / (df.get(word) || 1));
  const generic = (word) => modifiers.has(word) || (df.get(word) || 0) >= 4 && (df.get(word) || 0) / list.length > 0.15;
  const clusters = [];
  for (const { query, words } of list.sort((a, b) => (b.query.demand || 0) - (a.query.demand || 0) || a.query.q.localeCompare(b.query.q))) {
    const found = clusters.find((cluster) => similar(words, cluster.core, weight, generic));
    if (found) found.queries.push(query);
    else clusters.push({ core: words, queries: [query] });
  }
  return clusters;
}

export function mergeQueries({ gsc, webmaster, topvisor, wordstat }) {
  const map = new Map();
  const get = (q) => {
    const id = key(q);
    if (!id) return null;
    if (!map.has(id)) map.set(id, { q: id, freq: null, impressions: 0, shows: 0, clicks: 0, position: null, url: '', urlWeight: -1, positionSource: '' });
    return map.get(id);
  };
  for (const row of wordstat?.demand || []) { const item = get(row.q); if (item) item.freq = Math.max(item.freq ?? 0, row.freq || 0); }
  for (const row of webmaster?.queries || []) {
    const item = get(row.q);
    if (!item) continue;
    item.shows += row.shows || 0;
    item.clicks = Math.max(item.clicks, row.clicks || 0);
    if (row.position && !item.positionSource) { item.position = row.position; item.positionSource = 'webmaster'; }
  }
  for (const row of gsc?.rows || []) {
    const item = get(row.q);
    if (!item) continue;
    item.impressions += row.impressions || 0;
    item.clicks = Math.max(item.clicks, row.clicks || 0);
    if (row.url && (row.impressions || 0) > item.urlWeight && row.position <= 50) { item.url = row.url; item.urlWeight = row.impressions || 0; }
    if (row.position && item.positionSource !== 'topvisor' && item.positionSource !== 'gsc') { item.position = row.position; item.positionSource = 'gsc'; }
  }
  for (const row of topvisor?.positions || []) {
    const item = get(row.q);
    if (!item) continue;
    if (row.position) { item.position = row.position; item.positionSource = 'topvisor'; }
    if (row.url && (row.position ?? 99) <= 50) { item.url = row.url; item.urlWeight = Infinity; }
  }
  return [...map.values()].map(({ urlWeight, ...item }) => ({ ...item, demand: item.freq ?? Math.max(item.impressions, item.shows) }));
}

export function analyze({ crawl, metrika, gsc, webmaster, topvisor, wordstat, articlesPath = '/blog/' }) {
  const pages = (crawl?.pages || []).map((page) => ({ ...page, kind: pageKind(page.url, articlesPath), inlinks: 0, outlinks: 0 }));
  const byUrl = new Map(pages.map((page) => [page.url, page]));
  const pairs = new Set();
  const links = [];
  for (const link of crawl?.links || []) {
    if (!byUrl.has(link.from) || !byUrl.has(link.to) || link.from === link.to) continue;
    links.push(link);
    const pair = link.from + ' ' + link.to;
    if (pairs.has(pair)) continue;
    pairs.add(pair);
    byUrl.get(link.from).outlinks += 1;
    byUrl.get(link.to).inlinks += 1;
  }
  const queries = mergeQueries({ gsc, webmaster, topvisor, wordstat });
  const landingPages = pages.filter((page) => page.kind !== 'home' && page.kind !== 'category').map((page) => ({ page, words: new Set(stems(`${page.title} ${page.h1}`)) }));

  // 1) запросы с посадочной из позиций группируются по URL; 2) остальные — по общим основам слов.
  const byLanding = new Map();
  const loose = [];
  for (const query of queries) {
    if (query.url) {
      if (!byLanding.has(query.url)) byLanding.set(query.url, []);
      byLanding.get(query.url).push(query);
    } else loose.push(query);
  }
  const groups = [
    ...[...byLanding].map(([url, list]) => ({ landing: url, queries: list })),
    ...clusterQueries(loose).map((cluster) => {
      let best = null;
      for (const candidate of landingPages) {
        const score = cluster.core.filter((word) => candidate.words.has(word)).length / cluster.core.length;
        if (score >= 0.75 && (!best || score > best.score)) best = { score, url: candidate.page.url };
      }
      return { landing: best?.url || '', queries: cluster.queries };
    }),
  ];
  const clusters = groups.map(({ landing, queries: list }) => {
    list.sort((a, b) => b.demand - a.demand || a.q.localeCompare(b.q));
    const demand = list.reduce((sum, item) => sum + (item.demand || 0), 0);
    const ranked = list.filter((item) => item.position);
    const weight = ranked.reduce((sum, item) => sum + Math.max(1, item.demand), 0);
    const position = ranked.length ? round(ranked.reduce((sum, item) => sum + item.position * Math.max(1, item.demand), 0) / weight) : null;
    const status = !landing ? 'need_article' : position !== null && position <= 10 ? 'covered' : 'strengthen';
    return {
      name: capitalize(list[0].q), demand, landingUrl: landing, position, status,
      queries: list.slice(0, 50).map((item) => ({ q: item.q, freq: item.demand, position: item.position === null ? null : round(item.position), url: item.url })),
    };
  }).sort((a, b) => b.demand - a.demand).slice(0, 300);

  const positioned = queries.filter((item) => item.position);
  const sourceState = (data) => data?.source || 'off';
  const notes = [];
  if (topvisor?.source === 'real' && !topvisor.fresh) notes.push('Свежих позиций в Топвизоре нет. Проверку позиций запускаете вы в Топвизоре.');
  if (topvisor?.source === 'empty' || topvisor?.source === 'error') notes.push(`Топвизор: ${topvisor.fallback}`);
  if (![gsc, webmaster, topvisor, wordstat].some((data) => data && data.source !== 'off')) notes.push('Источники запросов не подключены (Search Console, Вебмастер, Топвизор, Вордстат) — кластеров и тем для статей нет.');
  const orphans = pages.filter((page) => page.kind !== 'home' && page.inlinks === 0).length;
  if (orphans) notes.push(`Страниц без входящих внутренних ссылок: ${orphans}.`);
  for (const [name, data] of Object.entries({ crawl, metrika, gsc, webmaster, topvisor, wordstat })) {
    if (data?.failed) notes.push(`${labels[name]}: ${data.fallback} Показаны демо-данные.`);
  }
  const summary = {
    pages: pages.length,
    indexed: webmaster?.indexed ?? null,
    queries: queries.length,
    clusters: clusters.length,
    needArticle: clusters.filter((item) => item.status === 'need_article').length,
    strengthen: clusters.filter((item) => item.status === 'strengthen').length,
    top10: positioned.filter((item) => item.position <= 10).length,
    traffic30d: metrika?.visits30d ?? null,
    avgPosition: positioned.length ? round(positioned.reduce((sum, item) => sum + item.position, 0) / positioned.length) : null,
    orphans,
    links: links.length,
    positionsDate: topvisor?.date || null,
    sources: { crawl: sourceState(crawl), metrika: sourceState(metrika), gsc: sourceState(gsc), webmaster: sourceState(webmaster), topvisor: sourceState(topvisor), wordstat: sourceState(wordstat) },
    notes,
    reasons: Object.fromEntries(Object.entries({ crawl, metrika, gsc, webmaster, topvisor, wordstat }).filter(([, data]) => data?.fallback).map(([name, data]) => [name, data.fallback])),
    failed: Object.entries({ crawl, metrika, gsc, webmaster, topvisor, wordstat }).filter(([, data]) => data?.failed).map(([name]) => name),
  };
  const used = Object.values(summary.sources).filter((value) => value !== 'off');
  const source = used.every((value) => value === 'demo') ? 'demo' : used.every((value) => value === 'real') ? 'real' : 'mixed';
  return { pages, links, clusters, summary, source };
}

const labels = { crawl: 'Обход сайта', metrika: 'Метрика', gsc: 'Search Console', webmaster: 'Вебмастер', topvisor: 'Топвизор', wordstat: 'Вордстат' };
