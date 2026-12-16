// Обход сайта: sitemap.xml + переходы по внутренним ссылкам (до 200 страниц того же хоста).
import { demoCrawl } from './demo.mjs';
import { safeGet } from '../netguard.mjs';
import { demoForced, hostOf, SourceError } from '../util.mjs';

const agent = 'Mozilla/5.0 (compatible; AmplitudaContentBot/1.0)';
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–' };
const decode = (text) => text.replace(/&(#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, (all, code) => {
  if (code[0] === '#') return String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1)));
  return entities[code.toLowerCase()] ?? all;
});
const text = (html) => decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

export function normalizeUrl(href, base, host) {
  const url = URL.parse(href.trim(), base);
  if (!url || !['http:', 'https:'].includes(url.protocol) || hostOf(url.host) !== host) return null;
  if (/\.(jpe?g|png|gif|webp|svg|pdf|zip|rar|docx?|xlsx?|mp4|mp3|css|js|ico|xml)$/i.test(url.pathname)) return null;
  url.hash = '';
  url.search = '';
  return url.href;
}

export function parsePage(html, url, host) {
  const body = html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ');
  const title = text(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] || '').slice(0, 300);
  const h1 = text(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(body)?.[1] || '').slice(0, 300);
  const main = /<body[^>]*>([\s\S]*)<\/body>/i.exec(body)?.[1] || body;
  const wordCount = (text(main).match(/[A-Za-zА-Яа-яЁё0-9]+/g) || []).length;
  const links = [];
  for (const match of main.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const to = normalizeUrl(decode(match[1]), url, host);
    if (to && to !== url) links.push({ from: url, to, anchor: (text(match[2]) || /alt=["']([^"']*)/i.exec(match[2])?.[1] || '').slice(0, 200) });
  }
  return { title, h1, words: wordCount, links };
}

async function sitemapUrls(origin, host, fetcher) {
  const found = new Set();
  const queue = [`${origin}/sitemap.xml`];
  for (let i = 0; i < queue.length && i < 6; i += 1) {
    try {
      const result = await fetcher(queue[i], { timeout: 10_000, headers: { 'User-Agent': agent } });
      if (!result.ok) continue;
      for (const [, loc] of result.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
        const value = decode(loc);
        if (/sitemap[^/]*\.xml$/i.test(value)) { if (hostOf(URL.parse(value)?.host) === host) queue.push(value); }
        else {
          const url = normalizeUrl(value, origin, host);
          if (url) found.add(url);
        }
        if (found.size >= 1000) break;
      }
    } catch {}
  }
  return [...found];
}

export async function crawlReal(domain, { limit = 200, fetcher, budget = 90_000 } = {}) {
  const host = hostOf(domain);
  if (!host) throw new SourceError('Не указан домен сайта.');
  // Только этот хост (с www и без), только публичные IP — см. netguard.mjs.
  fetcher ||= (url, options) => safeGet(url, { ...options, allowHost: (name) => hostOf(name) === host });
  const origin = `https://${host}`;
  const deadline = Date.now() + budget;
  const homeUrl = `${origin}/`;
  const home = await fetcher(homeUrl, { timeout: 12_000, headers: { 'User-Agent': agent } });
  if (!home.ok) throw new SourceError(`Главная страница ответила HTTP ${home.status}.`);
  const fromSitemap = await sitemapUrls(origin, host, fetcher);
  const depth = new Map([[homeUrl, 0]]);
  const queue = [homeUrl];
  const pages = [];
  const links = [];
  const seen = new Set([homeUrl]);
  const visit = async (url) => {
    const result = url === homeUrl ? home : await fetcher(url, { timeout: 10_000, headers: { 'User-Agent': agent } }).catch(() => null);
    if (!result?.ok || !/html/i.test(result.type)) return;
    const page = parsePage(result.text, url, host);
    pages.push({ url, title: page.title, h1: page.h1, words: page.words, depth: depth.get(url) ?? 4 });
    for (const item of page.links) {
      links.push(item);
      if (!seen.has(item.to)) {
        seen.add(item.to);
        depth.set(item.to, (depth.get(url) ?? 3) + 1);
        queue.push(item.to);
      }
    }
  };
  while (queue.length && pages.length < limit && Date.now() < deadline) {
    if (!queue.length) break;
    const batch = queue.splice(0, 4);
    await Promise.all(batch.map(visit));
    if (!queue.length) {
      const more = fromSitemap.filter((url) => !seen.has(url)).slice(0, 8);
      more.forEach((url) => { seen.add(url); queue.push(url); });
    }
  }
  const known = new Set(pages.map((page) => page.url));
  return { source: 'real', pages, links: links.filter((item) => known.has(item.to)), sitemap: fromSitemap.length };
}

export async function crawl(domain, options = {}) {
  if (demoForced()) return { ...demoCrawl(domain), fallback: 'Включён демо-режим (SEO_DEMO=1).' };
  try {
    const result = await crawlReal(domain, options);
    if (!result.pages.length) throw new SourceError('Не удалось прочитать ни одной страницы.');
    return result;
  } catch (error) {
    return { ...demoCrawl(domain), fallback: error.message || 'Сайт недоступен.', failed: true };
  }
}
