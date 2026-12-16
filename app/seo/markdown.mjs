// Минимальный Markdown → HTML для документов кабинета (RULES.md, HOOK_CONTRACT.md): заголовки, таблицы, списки, код, ссылки.
// Без зависимостей; весь текст экранируется, ссылки — только http(s) и относительные.
import { escapeHtml } from './util.mjs';

function inline(text) {
  const codes = [];
  let html = escapeHtml(text).replace(/`([^`]+)`/g, (_, code) => { codes.push(code); return `\u0000${codes.length - 1}\u0000`; });
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/|#)[^)\s]*)\)/g, (_, label, href) => `<a href="${href}" rel="noopener">${label}</a>`);
  return html.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${codes[Number(index)]}</code>`);
}
// Ячейки таблицы: | внутри `кода` и \| не делят ячейку.
function cells(line) {
  const text = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const out = [];
  let cell = '';
  let code = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '\\' && text[i + 1] === '|') { cell += '|'; i += 1; continue; }
    if (char === '`') code = !code;
    if (char === '|' && !code) { out.push(cell.trim()); cell = ''; continue; }
    cell += char;
  }
  out.push(cell.trim());
  return out;
}

export function markdownToHtml(source) {
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (/^```/.test(line)) {
      const body = [];
      for (index += 1; index < lines.length && !/^```/.test(lines[index]); index += 1) body.push(lines[index]);
      index += 1;
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) { out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`); index += 1; continue; }
    if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[index + 1] || '')) {
      const head = cells(line);
      const rows = [];
      for (index += 2; index < lines.length && /^\s*\|/.test(lines[index]); index += 1) rows.push(cells(lines[index]));
      out.push(`<div class="table"><table><thead><tr>${head.map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const list = /^\s*(-|\d+\.)\s+/.exec(line);
    if (list) {
      const ordered = list[1] !== '-';
      const items = [];
      while (index < lines.length && /^\s*(-|\d+\.)\s+/.test(lines[index])) { items.push(lines[index].replace(/^\s*(-|\d+\.)\s+/, '')); index += 1; }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (!line.trim()) { index += 1; continue; }
    const paragraph = [];
    while (index < lines.length && lines[index].trim() && !/^(#{1,4}\s|```|\s*\||\s*(-|\d+\.)\s)/.test(lines[index])) { paragraph.push(lines[index]); index += 1; }
    out.push(`<p>${inline(paragraph.join(' '))}</p>`);
  }
  return out.join('\n');
}

export function documentPage(title, markdown) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{margin:0;background:#f7f8fa;color:#1d2330;font:16px/1.6 Inter,"Segoe UI",Roboto,Arial,sans-serif}main{max-width:900px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:28px;line-height:1.25;margin:0 0 16px}h2{font-size:21px;margin:32px 0 10px}h3{font-size:18px;margin:24px 0 8px}
.table{overflow-x:auto;margin:12px 0}table{border-collapse:collapse;width:100%;background:#fff}th,td{border:1px solid #dfe3ea;padding:8px 10px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
th{background:#eef1f6}code{background:#eef1f6;border-radius:4px;padding:1px 5px;font-size:.92em;overflow-wrap:anywhere}pre{background:#fff;border:1px solid #dfe3ea;border-radius:8px;padding:12px;overflow:auto}
pre code{background:none;padding:0}a{color:#2f5bd3}</style></head><body><main>${markdownToHtml(markdown)}</main></body></html>`;
}
