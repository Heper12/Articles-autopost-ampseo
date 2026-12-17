// Небольшой санитайзер HTML статьи по allowlist. Всё, что не разрешено, выбрасывается;
// у неизвестных тегов остаётся только текст, у опасных (script, style…) — ничего.
import { escapeHtml } from './util.mjs';

const allowed = new Set(['p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'a', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img']);
const voids = new Set(['img']);
const dropWithContent = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'textarea', 'select', 'title', 'head']);
const aliases = { b: 'strong', i: 'em', h1: 'h2', h4: 'h3', h5: 'h3', h6: 'h3' };
const ownImage = /^(?:\/api\/seo\/images\/[0-9a-f-]{36}|(?:cover|hero)\.(?:jpg|png|svg))$/;

const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':', tab: '\t', newline: '\n' };
function decode(value) {
  return value.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);?/gi, (all, code) => {
    if (code[0] === '#') {
      const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return point > 0 && point < 0x110000 ? String.fromCodePoint(point) : '';
    }
    return named[code.toLowerCase()] ?? all;
  });
}

export function safeHref(value) {
  const href = decode(String(value || '')).replace(/[\u0000- \u007f-\u009f]/g, '');
  // Браузер считает «\» разделителем пути: /\host и \\host — это то же, что //host.
  if (!href || /^[\\/]{2}/.test(href)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href);
  if (scheme) return ['http', 'https'].includes(scheme[1].toLowerCase()) ? href : null;
  return href;
}

function attributes(source) {
  const result = {};
  for (const match of source.matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = match[1].toLowerCase();
    if (!(name in result)) result[name] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return result;
}

// Текст без тегов: экранируем всё, кроме уже корректных сущностей.
const text = (value) => value.replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z]+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Нормализация вложенности (модель может не закрыть <ol> или <li>, а закрывающие теги дописываются в конце):
// в ul/ol — только li; блок (p, h2, h3, blockquote, table, ul/ol) при открытом списке без открытого li закрывает список;
// h2/h3/table закрывают списки целиком; новый li закрывает предыдущий; блок внутри p/h2/h3 закрывает их; inline не держит блоки.
const inlineTags = new Set(['strong', 'em', 'a']);
const blockTags = new Set(['p', 'h2', 'h3', 'blockquote', 'table', 'ul', 'ol']);
const isList = (tag) => tag === 'ul' || tag === 'ol';
function normalizeNesting(tag, stack, out) {
  if (!blockTags.has(tag) && tag !== 'li') return;
  const closeTop = () => out.push(`</${stack.pop()}>`);
  while (stack.length && inlineTags.has(stack.at(-1))) closeTop();
  while (stack.length && ['p', 'h2', 'h3'].includes(stack.at(-1))) closeTop();
  if (tag === 'li') {
    const list = Math.max(stack.lastIndexOf('ul'), stack.lastIndexOf('ol'));
    if (list === -1) { out.push('<ul>'); stack.push('ul'); return; }
    while (stack.length > list + 1) closeTop();
    return;
  }
  if (tag === 'h2' || tag === 'h3' || tag === 'table') {
    const list = stack.findIndex(isList);
    if (list !== -1) while (stack.length > list) closeTop();
  }
  while (stack.length && isList(stack.at(-1))) closeTop();
}

export function sanitizeHtml(html, { imageAllowed = (src) => ownImage.test(src) } = {}) {
  const input = String(html || '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<![^>]*>/g, '').replace(/<\?[\s\S]*?\?>/g, '');
  const out = [];
  const stack = [];
  let skip = null;
  const token = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0;
  for (let match = token.exec(input); match; match = token.exec(input)) {
    const before = input.slice(last, match.index);
    last = token.lastIndex;
    if (!skip) out.push(text(before));
    const closing = Boolean(match[1]);
    const raw = match[2].toLowerCase();
    if (skip) {
      if (closing && raw === skip) skip = null;
      continue;
    }
    if (dropWithContent.has(raw)) {
      // Содержимое выбрасывается только до закрывающего тега; незакрытый тег не «съедает» остаток текста.
      if (!closing && !/\/\s*$/.test(match[3]) && new RegExp(`</${raw}\\s*>`, 'i').test(input.slice(token.lastIndex))) skip = raw;
      continue;
    }
    const tag = aliases[raw] || raw;
    if (!allowed.has(tag)) continue;
    if (closing) {
      const index = stack.lastIndexOf(tag);
      if (index === -1) continue;
      while (stack.length > index) out.push(`</${stack.pop()}>`);
      continue;
    }
    normalizeNesting(tag, stack, out);
    const attrs = attributes(match[3]);
    if (tag === 'a') {
      const href = safeHref(attrs.href);
      out.push(href ? `<a href="${escapeHtml(href)}">` : '<a>');
    } else if (tag === 'img') {
      const src = decode(attrs.src || '').trim();
      if (imageAllowed(src)) out.push(`<img src="${escapeHtml(src)}" alt="${escapeHtml(decode(attrs.alt || '').slice(0, 300))}">`);
      continue;
    } else if (tag === 'th' || tag === 'td') {
      const span = /^\d{1,2}$/.test(attrs.colspan || '') ? ` colspan="${attrs.colspan}"` : '';
      out.push(`<${tag}${span}>`);
    } else out.push(`<${tag}>`);
    if (!voids.has(tag)) stack.push(tag);
  }
  if (!skip) out.push(text(input.slice(last)));
  while (stack.length) out.push(`</${stack.pop()}>`);
  return out.join('').replace(/<(p|li|h2|h3|strong|em)>\s*<\/\1>/g, '').trim();
}

// Ссылки только на свой сайт: относительные пути и абсолютные адреса того же домена (с www и без).
// Остальные <a> разворачиваются в обычный текст.
export function keepSiteLinks(html, domain) {
  const host = String(domain || '').toLowerCase().replace(/^www\./, '');
  return String(html || '').replace(/<a(?: href="([^"]*)")?>([\s\S]*?)<\/a>/g, (all, href, inner) => {
    const value = href ? decode(href) : '';
    if (value.startsWith('/') && !value.startsWith('//')) return all;
    const url = /^https?:/i.test(value) ? URL.parse(value) : null;
    if (url && host && url.hostname.toLowerCase().replace(/^www\./, '') === host) return all;
    if (value && !/^[a-z][a-z0-9+.-]*:/i.test(value) && !value.startsWith('#') && !value.startsWith('//')) return all; // относительный путь без слеша
    return inner;
  });
}

export const plainText = (html) => decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
