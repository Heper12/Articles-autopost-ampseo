// Публикация статьи по цели сайта (site.target): адаптеры wp-posts / wp-cpt-existing / wp-plugin / modx-parent / static-dir / hook
// или тестовая (dry-run) в data/published/.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { join, posix } from 'node:path';
import { guardedLookup, publicHostname } from './netguard.mjs';
import { checksum, httpTransport, migrateCms, newNonce, sign } from './targets.mjs';
import { exec, normalizeRoot, readRemote, resolveInside, serviceDir, SshError, upload, withSsh, writeWithBackup } from './ssh.mjs';
import { escapeHtml, hostOf, originOf, shellQuote } from './util.mjs';
import { sanitizeHtml } from './sanitize.mjs';

const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/svg+xml': 'svg' };
const escapeRe = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const dryRunForced = () => process.env.SEO_PUBLISH_DRY_RUN === '1';

export function sectionPath(articlesPath) {
  const clean = String(articlesPath || '/blog/').replace(/^\/*|\/*$/g, '');
  return clean ? `/${clean}/` : '/';
}
export const articleUrl = (site, slug) => `${originOf(site.domain)}${sectionPath(site.articlesPath)}${slug}/`;
export const imageName = (image) => `${image.role}.${extension[image.type] || 'jpg'}`;

const dateText = (iso) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow' });

// Шаблон страницы статьи для static (и предпросмотра «как на сайте»).
export function renderPage({ article, site, project, images = {}, publishedAt = new Date().toISOString() }) {
  const url = articleUrl(site, article.slug);
  const host = hostOf(site.domain);
  const cover = images.cover ? (/^https?:|^\//.test(images.cover) ? images.cover : url + images.cover) : '';
  const ld = { '@context': 'https://schema.org', '@type': 'Article', headline: article.title, description: article.metaDescription, datePublished: publishedAt,
    mainEntityOfPage: url, ...(cover ? { image: cover } : {}), ...(site.author ? { author: { '@type': 'Person', name: site.author } } : {}),
    publisher: { '@type': 'Organization', name: project?.name || host } };
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(article.metaTitle || article.title)}</title>
<meta name="description" content="${escapeHtml(article.metaDescription)}">
<link rel="canonical" href="${escapeHtml(url)}">
${article.id ? `<meta name="amp-id" content="${escapeHtml(article.id)}">\n` : ''}<meta property="og:type" content="article">
<meta property="og:title" content="${escapeHtml(article.metaTitle || article.title)}">
<meta property="og:description" content="${escapeHtml(article.metaDescription)}">
<meta property="og:url" content="${escapeHtml(url)}">
${cover ? `<meta property="og:image" content="${escapeHtml(cover)}">\n` : ''}<meta property="article:published_time" content="${escapeHtml(publishedAt)}">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<style>
:root{--night:#241a35;--purple:#5c38b0;--blue:#465bda;--paper:#f6f5fa;--line:#e7e2ee;--ink:#1d1726;--muted:#6b6478}
*{box-sizing:border-box}body{margin:0;font:18px/1.65 Inter,"Segoe UI",Roboto,Arial,sans-serif;color:var(--ink);background:#fff}
header.site{border-bottom:1px solid var(--line);padding:16px 24px}header.site a{color:var(--night);font-weight:700;text-decoration:none}
.hero{background:var(--night);color:#fff}.hero img{display:block;width:100%;max-height:420px;object-fit:cover;border-radius:0}
main{max-width:760px;margin:0 auto;padding:32px 24px 64px}nav.crumbs{font-size:14px;color:var(--muted)}nav.crumbs a{color:var(--purple)}
h1{font-size:clamp(28px,4vw,40px);line-height:1.2;margin:12px 0 8px;color:var(--night)}.meta{color:var(--muted);font-size:14px;margin-bottom:24px}
.lead{font-size:20px;color:#3a3347;border-left:4px solid var(--purple);padding-left:16px;margin:0 0 28px}
h2{font-size:26px;line-height:1.3;margin:40px 0 12px;color:var(--night)}h3{font-size:20px;margin:28px 0 8px}
a{color:var(--purple)}blockquote{margin:24px 0;padding:16px 20px;background:var(--paper);border-radius:12px}
table{width:100%;border-collapse:collapse;margin:24px 0;font-size:16px}th,td{border:1px solid var(--line);padding:10px 12px;text-align:left}th{background:var(--paper)}
img{max-width:100%;height:auto;border-radius:12px}footer{border-top:1px solid var(--line);padding:24px;text-align:center;color:var(--muted);font-size:14px}
</style>
</head>
<body>
<header class="site"><a href="/">${escapeHtml(project?.name || host)}</a></header>
${images.hero ? `<div class="hero"><img src="${escapeHtml(images.hero)}" alt="${escapeHtml(article.title)}"></div>\n` : ''}<main>
<nav class="crumbs"><a href="/">Главная</a> → <a href="${escapeHtml(sectionPath(site.articlesPath))}">Статьи</a></nav>
<article>
<h1>${escapeHtml(article.title)}</h1>
<div class="meta">${escapeHtml(dateText(publishedAt))}${site.author ? ` · ${escapeHtml(site.author)}` : ''}</div>
<!--amp:content-->${article.lead ? `<p class="lead">${escapeHtml(article.lead)}</p>\n` : ''}${article.html}<!--/amp:content-->
</article>
</main>
<footer>© ${new Date(publishedAt).getFullYear()} ${escapeHtml(project?.name || host)}</footer>
</body>
</html>
`;
}

function dryRun({ article, site, project, images, dataDir }) {
  const dir = join(dataDir, 'published', article.projectId, article.slug);
  mkdirSync(dir, { recursive: true });
  const files = Object.fromEntries(images.map((image) => [image.role, imageName(image)]));
  for (const image of images) writeFileSync(join(dir, imageName(image)), image.bytes);
  writeFileSync(join(dir, 'index.html'), renderPage({ article, site, project, images: files }));
  return { mode: 'dry-run', url: articleUrl(site, article.slug), path: dir, remoteId: '', checksum: '' };
}

export class SiteChangedError extends SshError {
  constructor() {
    super('Статью правили на сайте после публикации — сервис её не перезаписал. Проверьте правки и опубликуйте с подтверждением («Перезаписать»).', 409);
    this.code = 'site_changed';
  }
}

// Данные статьи для плагина и хука (см. docs/integration/HOOK_CONTRACT.md).
export function payloadOf(article, site, images = [], { inline = true, paths = {}, options } = {}) {
  return {
    ampId: article.id || '', revision: article.revision || 0, source: 'amp-content',
    ...(options ? { options } : {}),
    title: article.title, slug: article.slug, metaTitle: article.metaTitle || '', metaDescription: article.metaDescription || '', lead: article.lead || '',
    content: article.html, keywords: article.keywords || [], links: article.links || [], cluster: article.clusterName || '',
    section: sectionPath(site.articlesPath), remoteId: article.remoteId || '', publishedAt: article.publishedAt || new Date().toISOString(),
    images: Object.fromEntries(images.map((image) => [image.role, {
      name: `${article.slug}-${imageName(image)}`, type: image.type,
      ...(inline ? { data: Buffer.from(image.bytes).toString('base64') } : { path: paths[image.role] }),
    }])),
  };
}
const lastJson = (text) => {
  const line = String(text || '').trim().split('\n').reverse().find((item) => item.trim().startsWith('{'));
  try { return line ? JSON.parse(line) : null; } catch { return null; }
};

// ——— static-dir: каталог раздела + шаблон с существующей статьи ———
export const extractRegion = (html) => /<!--amp:content-->([\s\S]*?)<!--\/amp:content-->/.exec(String(html || ''))?.[1] ?? null;

// Шаблон из статьи-образца: заменяем title/description/canonical/og, JSON-LD статьи и тело (маркеры → <article> → <main>).
export function applyTemplate(sample, { article, url, images = {}, publishedAt = new Date().toISOString() }) {
  let html = String(sample);
  const title = escapeHtml(article.metaTitle || article.title);
  const description = escapeHtml(article.metaDescription || '');
  const setMeta = (pattern, replacement, insert) => { html = pattern.test(html) ? html.replace(pattern, replacement) : insert ? html.replace(/<\/head>/i, `${insert}\n</head>`) : html; };
  setMeta(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`, `<title>${title}</title>`);
  setMeta(/<meta\s+name=["']description["'][^>]*>/i, `<meta name="description" content="${description}">`, `<meta name="description" content="${description}">`);
  setMeta(/<link\s+rel=["']canonical["'][^>]*>/i, `<link rel="canonical" href="${escapeHtml(url)}">`, `<link rel="canonical" href="${escapeHtml(url)}">`);
  setMeta(/<meta\s+property=["']og:title["'][^>]*>/i, `<meta property="og:title" content="${title}">`);
  setMeta(/<meta\s+property=["']og:description["'][^>]*>/i, `<meta property="og:description" content="${description}">`);
  setMeta(/<meta\s+property=["']og:url["'][^>]*>/i, `<meta property="og:url" content="${escapeHtml(url)}">`);
  setMeta(/<meta\s+property=["']og:image["'][^>]*>/i, images.cover ? `<meta property="og:image" content="${escapeHtml(url + images.cover)}">` : '');
  setMeta(/<meta\s+name=["']amp-id["'][^>]*>/i, `<meta name="amp-id" content="${escapeHtml(article.id || '')}">`, `<meta name="amp-id" content="${escapeHtml(article.id || '')}">`);
  html = html.replace(/<script[^>]*application\/ld\+json[^>]*>[\s\S]*?(Article|BlogPosting|NewsArticle)[\s\S]*?<\/script>\s*/gi, '');
  const ld = { '@context': 'https://schema.org', '@type': 'Article', headline: article.title, description: article.metaDescription, datePublished: publishedAt, mainEntityOfPage: url };
  html = html.replace(/<\/head>/i, `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>\n</head>`);
  const hero = images.hero ? `<p class="amp-hero"><img src="${escapeHtml(images.hero)}" alt="${escapeHtml(article.title)}"></p>\n` : '';
  const lead = article.lead ? `<p class="lead">${escapeHtml(article.lead)}</p>\n` : '';
  if (/<!--amp:content-->[\s\S]*?<!--\/amp:content-->/.test(html)) {
    html = html.replace(/<!--amp:content-->[\s\S]*?<!--\/amp:content-->/, () => `<!--amp:content-->${hero}${lead}${article.html}<!--/amp:content-->`);
    html = html.replace(/<h1([^>]*)>[\s\S]*?<\/h1>/i, (_, attrs) => `<h1${attrs}>${escapeHtml(article.title)}</h1>`);
    return html;
  }
  for (const tag of ['article', 'main']) {
    const pattern = new RegExp(`(<${tag}\\b[^>]*>)([\\s\\S]*?)(<\\/${tag}>)`, 'i');
    if (!pattern.test(html)) continue;
    const outsideH1 = /<h1[\s>]/i.test(html.replace(pattern, ''));
    html = html.replace(pattern, (_, open, _inner, close) => `${open}\n${outsideH1 ? '' : `<h1>${escapeHtml(article.title)}</h1>\n`}<!--amp:content-->${hero}${lead}${article.html}<!--/amp:content-->\n${close}`);
    if (outsideH1) html = html.replace(/<h1([^>]*)>[\s\S]*?<\/h1>/i, (_, attrs) => `<h1${attrs}>${escapeHtml(article.title)}</h1>`);
    return html;
  }
  throw new SshError('В статье-образце не найден блок статьи (<article>, <main> или маркеры <!--amp:content-->). Добавьте маркеры в образец.', 400);
}

const staticDirOf = (ctx) => sectionPath(ctx.settings.dir || ctx.site.articlesPath);
const staticRemote = (ctx) => posix.join(staticDirOf(ctx), ctx.article.slug, 'index.html');

// Список статей раздела static: amp-articles.json всегда; index.html раздела — между маркерами <!--amp:list-->…<!--/amp:list-->,
// а если index.html нет — создаётся страница со списком. Чужой index.html без маркеров не трогаем.
export function listMarkup(items) {
  const rows = items.map((item) => `<li class="amp-list-item"><a href="${escapeHtml(item.slug)}/">${escapeHtml(item.title)}</a>${item.publishedAt ? ` <time datetime="${escapeHtml(item.publishedAt)}">${escapeHtml(dateText(item.publishedAt))}</time>` : ''}${item.lead ? `<p>${escapeHtml(item.lead)}</p>` : ''}</li>`);
  return `<ul class="amp-list">\n${rows.join('\n')}\n</ul>`;
}
export function listPage({ site, project, items }) {
  const host = hostOf(site.domain);
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Статьи — ${escapeHtml(project?.name || host)}</title>
<link rel="canonical" href="${escapeHtml(`${originOf(site.domain)}${sectionPath(site.articlesPath)}`)}">
<style>body{margin:0;font:18px/1.6 Inter,"Segoe UI",Roboto,Arial,sans-serif;color:#1d1726}main{max-width:760px;margin:0 auto;padding:32px 24px 64px}.amp-list{list-style:none;padding:0}.amp-list-item{padding:16px 0;border-bottom:1px solid #e7e2ee}.amp-list-item a{font-size:20px;font-weight:600;color:#5c38b0}.amp-list-item time{color:#6b6478;font-size:14px}.amp-list-item p{margin:6px 0 0}</style>
</head>
<body>
<main>
<h1>Статьи</h1>
<!--amp:list-->${listMarkup(items)}<!--/amp:list-->
</main>
</body>
</html>
`;
}
async function updateStaticList(client, ctx, current) {
  const root = normalizeRoot(ctx.site.webRoot);
  const section = staticDirOf(ctx);
  const items = (ctx.list || []).filter((item) => item.id !== ctx.article.id && item.slug);
  if (current) items.push(current);
  items.sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')));
  const dir = resolveInside(root, posix.join('.', section));
  await exec(client, `mkdir -p ${shellQuote(dir)}`);
  const json = Buffer.from(JSON.stringify(items.map(({ slug, title, lead, publishedAt }) => ({ slug, title, lead, publishedAt, url: `${originOf(ctx.site.domain)}${section}${slug}/` })), null, 1));
  const index = await readRemote(client, `${dir}/index.html`);
  const files = [{ path: `${dir}/amp-articles.json`, bytes: json }];
  let note = '';
  if (!index) files.push({ path: `${dir}/index.html`, bytes: Buffer.from(listPage({ site: { ...ctx.site, articlesPath: section }, project: ctx.project, items })) });
  else if (/<!--amp:list-->[\s\S]*?<!--\/amp:list-->/.test(index.toString('utf8'))) {
    files.push({ path: `${dir}/index.html`, bytes: Buffer.from(index.toString('utf8').replace(/<!--amp:list-->[\s\S]*?<!--\/amp:list-->/, () => `<!--amp:list-->${listMarkup(items)}<!--/amp:list-->`)) });
  } else note = `Список статей: в ${section}index.html нет маркеров <!--amp:list--><!--/amp:list--> — список записан только в amp-articles.json.`;
  await upload(client, files);
  return note;
}

const staticDir = {
  async publish(client, ctx) {
    const { article, site, project, images, settings } = ctx;
    const root = normalizeRoot(site.webRoot);
    const section = staticDirOf(ctx);
    const dir = resolveInside(root, posix.join('.', section, article.slug));
    const made = await exec(client, `mkdir -p ${shellQuote(dir)}`);
    if (made.code !== 0) throw new SshError('Не удалось создать папку статьи на сервере.', 502);
    const files = Object.fromEntries(images.map((image) => [image.role, imageName(image)]));
    const url = `${originOf(site.domain)}${section}${article.slug}/`;
    let page;
    if (settings.templateFrom) {
      const sample = await readRemote(client, resolveInside(root, `.${settings.templateFrom}`));
      if (!sample) throw new SshError(`Статья-образец ${settings.templateFrom} не найдена на сервере.`, 400);
      page = applyTemplate(sample.toString('utf8'), { article, url, images: files });
    } else page = renderPage({ article, site: { ...site, articlesPath: section }, project, images: files });
    await upload(client, [...images.map((image) => ({ path: `${dir}/${imageName(image)}`, bytes: image.bytes })), { path: `${dir}/index.html`, bytes: Buffer.from(page) }]);
    const sitemap = await readRemote(client, `${root}/sitemap.xml`);
    if (sitemap && !sitemap.toString('utf8').includes(`<loc>${url}</loc>`) && sitemap.toString('utf8').includes('</urlset>')) {
      const entry = `  <url><loc>${escapeHtml(url)}</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod></url>\n</urlset>`;
      await writeWithBackup(client, root, 'sitemap.xml', sitemap.toString('utf8').replace('</urlset>', entry));
    }
    const listNote = await updateStaticList(client, ctx, { id: article.id, slug: article.slug, title: article.title, lead: article.lead, publishedAt: article.publishedAt || new Date().toISOString() });
    return { url, remoteId: staticRemote(ctx), checksum: checksum(extractRegion(page)), path: dir, note: listNote };
  },
  // Удаление: только папка нашей статьи (в index.html — наш amp-id), запись в sitemap.xml и строка в списке статей.
  async remove(client, ctx) {
    const root = normalizeRoot(ctx.site.webRoot);
    const file = resolveInside(root, `.${ctx.article.remoteId || staticRemote(ctx)}`);
    const page = await readRemote(client, file);
    if (!page) { await updateStaticList(client, ctx, null); return { removed: false, missing: true }; }
    const mark = /<meta\s+name=["']amp-id["']\s+content=["']([^"']*)["']/i.exec(page.toString('utf8'))?.[1] || '';
    if (mark !== ctx.article.id) throw new SshError('Страница на сайте создана не сервисом (нет пометки amp-id этой статьи) — сервис её не удалил.', 409);
    const dir = posix.dirname(file);
    if (dir === root || !dir.startsWith(`${root}/`)) throw new SshError('Недопустимый путь статьи.', 400);
    await exec(client, `rm -rf ${shellQuote(dir)}`);
    const url = `${originOf(ctx.site.domain)}${staticDirOf(ctx)}${ctx.article.slug}/`;
    const sitemap = await readRemote(client, `${root}/sitemap.xml`);
    if (sitemap && sitemap.toString('utf8').includes(`<loc>${escapeHtml(url)}</loc>`)) {
      const next = sitemap.toString('utf8').replace(new RegExp(`\\s*<url><loc>${escapeRe(escapeHtml(url))}</loc>[\\s\\S]*?</url>`), '');
      await writeWithBackup(client, root, 'sitemap.xml', next);
    }
    await updateStaticList(client, ctx, null);
    return { removed: true };
  },
  async status(client, ctx) {
    const root = normalizeRoot(ctx.site.webRoot);
    const file = await readRemote(client, resolveInside(root, `.${ctx.article.remoteId || staticRemote(ctx)}`));
    if (!file) return { exists: false };
    const region = extractRegion(file.toString('utf8'));
    return { exists: true, checksum: region === null ? 'no-markers' : checksum(region) };
  },
  async ping(client, ctx) {
    const root = normalizeRoot(ctx.site.webRoot);
    const dir = resolveInside(root, `.${staticDirOf(ctx)}`);
    const result = await exec(client, `test -d ${shellQuote(dir)} && echo dir-ok; ${ctx.settings.templateFrom ? `test -f ${shellQuote(resolveInside(root, `.${ctx.settings.templateFrom}`))} && echo tpl-ok` : 'echo tpl-ok'}; ` +
      `test -f ${shellQuote(`${root}/wp-config.php`)} && echo cms-wordpress; { test -f ${shellQuote(`${root}/config.core.php`)} || test -d ${shellQuote(`${root}/core/model/modx`)} || test -d ${shellQuote(`${root}/core/src/Revolution`)}; } && echo cms-modx; true`);
    if (!result.stdout.includes('tpl-ok')) throw new SshError('Статья-образец не найдена на сервере.', 400);
    const note = result.stdout.includes('dir-ok') ? 'Каталог раздела найден.' : 'Каталога раздела ещё нет — он будет создан при первой публикации.';
    const cms = result.stdout.includes('cms-wordpress') ? 'WordPress' : result.stdout.includes('cms-modx') ? 'MODX' : '';
    // Статические HTML-файлы в корне CMS-сайта — почти всегда ошибка выбора цели.
    return cms ? { note, warning: `Похоже, это сайт на ${cms}: цель «статический каталог» положит статьи HTML-файлами мимо CMS. Выберите цель для ${cms} («Найти раздел статей»).` } : note;
  },
};

// ——— MODX: скрипт без интерполяции данных, всё — base64(JSON) первым аргументом ———
// Поиск: по remoteId (ID ресурса), иначе по alias в том же родителе — повтор не создаёт дубль.
// MODX 2 (core/model/modx) и MODX 3 (core/src/Revolution + composer autoload, классы с пространством имён).
export const modxBoot = `if (is_file(MODX_CORE_PATH . 'vendor/autoload.php') && is_file(MODX_CORE_PATH . 'src/Revolution/modX.php')) {
  require_once MODX_CORE_PATH . 'vendor/autoload.php';
  $modx = new \\MODX\\Revolution\\modX();
  $R = 'MODX\\Revolution\\modResource'; $D = 'MODX\\Revolution\\modDocument';
} else {
  require_once MODX_CORE_PATH . 'model/modx/modx.class.php';
  $modx = new modX(); $R = 'modResource'; $D = 'modDocument';
}
$modx->initialize('web');`;
export const modxScript = `<?php
// Публикация ресурса MODX сервисом «Амплитуда · Контент». Скрипт удаляется сразу после выполнения.
$data = json_decode(base64_decode($argv[1] ?? ''), true);
if (!is_array($data)) { fwrite(STDERR, "bad input\\n"); exit(2); }
define('MODX_API_MODE', true);
$root = rtrim($data['webRoot'], '/');
if (is_file($root . '/config.core.php')) include $root . '/config.core.php';
if (!defined('MODX_CORE_PATH')) define('MODX_CORE_PATH', $root . '/core/');
${modxBoot}
$action = $data['action'] ?? 'publish';
if ($action === 'ping') { echo json_encode(array('ok' => true)); exit(0); }
$resource = null;
if (!empty($data['remoteId']) && ctype_digit((string)$data['remoteId'])) {
  $candidate = $modx->getObject($R, array('id' => (int)$data['remoteId']));
  if ($candidate && (int)$candidate->get('parent') === (int)$data['parentId']) $resource = $candidate;
}
if (!$resource) $resource = $modx->getObject($R, array('alias' => $data['slug'], 'parent' => (int)$data['parentId']));
// Ресурс с пометкой amp_id другой статьи — чужой: не удаляем и не меняем картинки.
$ours = false;
if ($resource && ($action === 'delete' || $action === 'images')) {
  $mark = (string)$resource->getTVValue('amp_id');
  $ours = $mark === '' ? !empty($data['remoteId']) : $mark === (string)($data['ampId'] ?? '');
}
if ($action === 'delete') {
  if (!$resource) { echo json_encode(array('removed' => false, 'missing' => true)); exit(0); }
  if (!$ours) { echo json_encode(array('error' => 'foreign')); exit(0); }
  $resource->set('deleted', 1); $resource->set('published', 0);
  if (!$resource->save()) { fwrite(STDERR, "save failed\n"); exit(2); }
  $modx->cacheManager->refresh();
  echo json_encode(array('removed' => true)); exit(0);
}
if ($action === 'images') {
  if (!$resource || !$ours) { echo json_encode(array('error' => $resource ? 'foreign' : 'missing')); exit(0); }
  if (!empty($data['cover']) && !empty($data['coverTv'])) $resource->setTVValue($data['coverTv'], $data['cover']);
  $content = (string)$resource->get('content');
  if (!empty($data['heroHtml'])) {
    $next = preg_replace('~^<p><img src="/assets/images/blog/[^"]*"[^>]*></p>\n?~', $data['heroHtml'], $content, 1, $count);
    if ($count) { $resource->set('content', $next); $resource->save(); $content = $next; }
  }
  $modx->cacheManager->refresh();
  echo json_encode(array('id' => $resource->get('id'), 'content' => $content)); exit(0);
}
if ($action === 'status') {
  echo json_encode($resource ? array('exists' => true, 'id' => $resource->get('id'), 'content' => (string)$resource->get('content')) : array('exists' => false));
  exit(0);
}
$created = !$resource;
if ($created) $resource = $modx->newObject($D);
$resource->fromArray(array(
  'pagetitle' => $data['title'], 'longtitle' => $data['metaTitle'], 'description' => $data['metaDescription'],
  'introtext' => $data['lead'], 'alias' => $data['slug'], 'content' => $data['content'], 'parent' => (int)$data['parentId'],
  'published' => 1, 'hidemenu' => 0, 'searchable' => 1, 'richtext' => 1,
));
if ($created) $resource->set('publishedon', time());
if ((int)$data['templateId'] > 0) $resource->set('template', (int)$data['templateId']);
if (!$resource->save()) { fwrite(STDERR, "save failed\\n"); exit(2); }
if (!empty($data['cover']) && !empty($data['coverTv'])) { $resource->setTVValue($data['coverTv'], $data['cover']); }
if (!empty($data['ampId'])) { $resource->setTVValue('amp_id', $data['ampId']); }
$modx->cacheManager->refresh();
echo json_encode(array('id' => $resource->get('id'), 'created' => $created, 'url' => $modx->makeUrl($resource->get('id'), '', '', 'full'), 'content' => (string)$resource->get('content')));
`;

async function runModx(client, ctx, data) {
  const root = normalizeRoot(ctx.site.webRoot);
  const temp = await serviceDir(client, 'tmp', root);
  const php = ctx.settings.php || 'php';
  try {
    await upload(client, [...(data.uploads || []), { path: `${temp}/publish.php`, bytes: Buffer.from(modxScript) }]);
    const { uploads: _, ...rest } = data;
    const payload = Buffer.from(JSON.stringify({ ...rest, webRoot: root })).toString('base64');
    const result = await exec(client, `${shellQuote(php)} ${shellQuote(temp + '/publish.php')} ${shellQuote(payload)}`, { timeout: 60_000 });
    if (result.code !== 0) throw new SshError(`MODX не выполнил запрос (код ${result.code}). ${result.stderr.slice(0, 300)}`.trim(), 502);
    const answer = lastJson(result.stdout);
    if (!answer) throw new SshError('MODX вернул неожиданный ответ. Проверьте ресурс в админке.', 502);
    return answer;
  } finally {
    await exec(client, `rm -rf ${shellQuote(temp)}`).catch(() => {});
  }
}
const modxNames = (article, images) => Object.fromEntries(images.map((image) => [image.role, `${article.slug}-${image.role}-${createHash('sha1').update(image.bytes).digest('hex').slice(0, 8)}.${extension[image.type] || 'jpg'}`]));
const modxBase = (ctx) => ({ slug: ctx.article.slug, remoteId: String(ctx.article.remoteId || '').replace(/^modx:/, ''), parentId: Number(ctx.settings.parentId) || 0 });

const modxParent = {
  async publish(client, ctx) {
    const { article, site, images, settings } = ctx;
    const root = normalizeRoot(site.webRoot);
    const imageDir = resolveInside(root, 'assets/images/blog');
    await exec(client, `mkdir -p ${shellQuote(imageDir)}`);
    const names = modxNames(article, images);
    const heroImg = names.hero ? `<p><img src="/assets/images/blog/${names.hero}" alt="${escapeHtml(article.title)}"></p>\n` : '';
    const answer = await runModx(client, ctx, {
      ...article, ...modxBase(ctx), action: 'publish', ampId: article.id || '', content: heroImg + article.html, templateId: Number(settings.templateId) || 0,
      cover: names.cover ? `assets/images/blog/${names.cover}` : '', coverTv: /^[\w-]{1,50}$/.test(settings.coverTv || '') ? settings.coverTv : 'image',
      uploads: images.map((image) => ({ path: `${imageDir}/${names[image.role]}`, bytes: image.bytes })),
    });
    return { url: answer.url || articleUrl(site, article.slug), remoteId: `modx:${answer.id}`, path: `modx:${answer.id}`, updated: answer.created === false,
      checksum: checksum(answer.content ?? heroImg + article.html) };
  },
  async remove(client, ctx) {
    const answer = await runModx(client, ctx, { ...modxBase(ctx), action: 'delete', ampId: ctx.article.id || '' });
    if (answer.error === 'foreign') throw new SshError('Ресурс MODX создан не сервисом (другая пометка amp_id) — сервис его не удалил.', 409);
    return answer;
  },
  // Только картинки: новые файлы (имя с хешем — без кеша браузера), TV обложки и картинка в начале текста.
  async images(client, ctx) {
    const { article, site, images, settings } = ctx;
    const root = normalizeRoot(site.webRoot);
    const imageDir = resolveInside(root, 'assets/images/blog');
    await exec(client, `mkdir -p ${shellQuote(imageDir)}`);
    const names = modxNames(article, images);
    const answer = await runModx(client, ctx, {
      ...modxBase(ctx), action: 'images', ampId: article.id || '',
      cover: names.cover ? `assets/images/blog/${names.cover}` : '', coverTv: /^[\w-]{1,50}$/.test(settings.coverTv || '') ? settings.coverTv : 'image',
      heroHtml: names.hero ? `<p><img src="/assets/images/blog/${names.hero}" alt="${escapeHtml(article.title)}"></p>\n` : '',
      uploads: images.map((image) => ({ path: `${imageDir}/${names[image.role]}`, bytes: image.bytes })),
    });
    if (answer.error === 'foreign') throw new SshError('Ресурс MODX создан не сервисом — картинки не обновлены.', 409);
    if (answer.error === 'missing') throw new SshError('Ресурса статьи на сайте нет — опубликуйте статью заново.', 404);
    return { content: answer.content };
  },
  async status(client, ctx) {
    const answer = await runModx(client, ctx, { ...modxBase(ctx), action: 'status' });
    return answer.exists ? { exists: true, checksum: checksum(answer.content) } : { exists: false };
  },
  async ping(client, ctx) {
    await runModx(client, ctx, { ...modxBase(ctx), action: 'ping' });
    return 'MODX отвечает.';
  },
};

// ——— WordPress через WP-CLI: post или существующий тип записей ———
// Значения — только в форме --ключ=значение (в одинарных кавычках), позиционный аргумент — наш путь к файлу.
const wpCommand = (ctx) => `${shellQuote(ctx.settings.wp || 'wp')} --path=${shellQuote(normalizeRoot(ctx.site.webRoot))}`;
const postTypeOf = (ctx) => (ctx.target.type === 'wp-cpt-existing' ? ctx.settings.postType : 'post');
const firstId = (text) => String(text || '').trim().split(/\s+/).find((id) => /^\d+$/.test(id)) || null;

async function findWpPost(client, ctx) {
  const wp = wpCommand(ctx);
  const type = postTypeOf(ctx);
  const known = /^wp:(\d+)$/.exec(ctx.article.remoteId || '')?.[1];
  if (known) {
    const check = await exec(client, `${wp} post get ${known} --field=post_type`);
    if (check.code === 0 && check.stdout.trim() === type) return known;
  }
  if (ctx.article.id) {
    const byMeta = await exec(client, `${wp} post list --post_type=${shellQuote(type)} --post_status=any --meta_key=amp_id --meta_value=${shellQuote(ctx.article.id)} --field=ID --format=ids`);
    const id = byMeta.code === 0 ? firstId(byMeta.stdout) : null;
    if (id) return id;
  }
  const bySlug = await exec(client, `${wp} post list --post_type=${shellQuote(type)} --post_status=any --name=${shellQuote(ctx.article.slug)} --field=ID --format=ids`);
  const id = bySlug.code === 0 ? firstId(bySlug.stdout) : null;
  if (!id) return null;
  // Запись с тем же адресом, но без нашей пометки amp_id — чужая (создана не сервисом): не перезаписываем.
  const mark = await exec(client, `${wp} post meta get ${id} amp_id`);
  const ampId = mark.code === 0 ? mark.stdout.trim() : '';
  if (!ampId || (ctx.article.id && ampId !== ctx.article.id)) throw new SlugTakenError();
  return id;
}

export class SlugTakenError extends SshError {
  constructor() {
    super('На сайте уже есть запись с таким адресом, созданная не сервисом. Сервис её не перезаписал — опубликуйте статью с другим адресом.', 409);
    this.code = 'slug_taken';
  }
}

// Запись статьи на сайте: по remoteId или amp_id; запись без нашей пометки amp_id — чужая.
async function ownWpPost(client, ctx) {
  const wp = wpCommand(ctx);
  let id = /^wp:(\d+)$/.exec(ctx.article.remoteId || '')?.[1] || null;
  if (id && (await exec(client, `${wp} post get ${id} --field=ID`)).code !== 0) id = null;
  if (!id && ctx.article.id) {
    const byMeta = await exec(client, `${wp} post list --post_type=any --post_status=any --meta_key=amp_id --meta_value=${shellQuote(ctx.article.id)} --field=ID --format=ids`);
    id = byMeta.code === 0 ? firstId(byMeta.stdout) : null;
  }
  if (!id) return null;
  const mark = await metaGet(client, wp, id, 'amp_id');
  if (mark !== ctx.article.id) throw new SshError('Запись на сайте создана не сервисом (другая пометка amp_id) — сервис её не тронул.', 409);
  return id;
}
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const metaGet = async (client, wp, id, key) => { if (!id) return ''; const r = await exec(client, `${wp} post meta get ${id} ${key}`); return r.code === 0 ? r.stdout.trim() : ''; };
// Картинка в медиатеку WordPress без дублей: тот же файл (sha1) не загружается повторно.
async function importOnce(client, wp, { path, postId, existingId, hashKey, extra = '' }) {
  const hash = sha1(path.bytes);
  if (existingId && (await metaGet(client, wp, existingId, hashKey)) === hash) return { hash, reused: true };
  const result = await exec(client, `${wp} media import ${shellQuote(path.file)}${postId ? ` --post_id=${postId}` : ''}${extra} --porcelain`, { timeout: 60_000 });
  const id = firstId(result.stdout.trim().split('\n').at(-1));
  return { hash, id, reused: false };
}

const wpCli = {
  async publish(client, ctx) {
    const { article, site, images, settings } = ctx;
    const root = normalizeRoot(site.webRoot);
    const temp = await serviceDir(client, 'tmp', root);
    const wp = wpCommand(ctx);
    const type = postTypeOf(ctx);
    const file = (image) => ({ file: `${temp}/${imageName(image)}`, bytes: image.bytes });
    try {
      await upload(client, images.map((image) => ({ path: `${temp}/${imageName(image)}`, bytes: image.bytes })));
      const existing = await findWpPost(client, ctx);
      // Картинка главного экрана в начале статьи (по настройке; по умолчанию — нет).
      const hero = images.find((image) => image.role === 'hero' && image.type !== 'image/svg+xml');
      let heroHtml = '';
      const heroMeta = {};
      if (settings.heroInContent === 'yes' && hero) {
        const imported = await importOnce(client, wp, { path: file(hero), existingId: existing, hashKey: '_amp_hero_hash' });
        const heroUrl = imported.reused ? await metaGet(client, wp, existing, '_amp_hero_url') : imported.id ? (await exec(client, `${wp} post get ${imported.id} --field=guid`)).stdout.trim() : '';
        if (/^https?:\/\//.test(heroUrl)) {
          heroHtml = `<p class="amp-hero"><img src="${escapeHtml(heroUrl)}" alt="${escapeHtml(article.title)}"></p>\n`;
          Object.assign(heroMeta, { _amp_hero_hash: imported.hash, _amp_hero_url: heroUrl });
        }
      }
      await upload(client, [{ path: `${temp}/content.html`, bytes: Buffer.from(heroHtml + article.html) }]);
      const meta = { _yoast_wpseo_metadesc: article.metaDescription, _yoast_wpseo_title: article.metaTitle, rank_math_title: article.metaTitle, rank_math_description: article.metaDescription,
        amp_id: article.id || '', amp_source: 'amp-content', amp_revision: String(article.revision || 0), ...heroMeta, ...(settings.template ? { _wp_page_template: settings.template } : {}) };
      const extra = type === 'post' ? `${settings.category ? ` --post_category=${shellQuote(settings.category)}` : ''}${settings.tags ? ` --tags_input=${shellQuote(settings.tags)}` : ''}` : '';
      const fields = `--post_title=${shellQuote(article.title)} --post_name=${shellQuote(article.slug)} --post_excerpt=${shellQuote(article.lead)} --meta_input=${shellQuote(JSON.stringify(meta))}${extra}`;
      const command = existing
        ? `${wp} post update ${existing} ${shellQuote(temp + '/content.html')} --post_status=publish ${fields}`
        : `${wp} post create ${shellQuote(temp + '/content.html')} --post_type=${shellQuote(type)} --post_status=publish ${fields} --porcelain`;
      const saved = await exec(client, command, { timeout: 60_000 });
      const id = existing || saved.stdout.trim().split('\n').at(-1);
      if (saved.code !== 0 || !/^\d+$/.test(id)) throw new SshError(`WordPress не сохранил запись. ${saved.stderr.slice(0, 300)}`.trim(), 502);
      if (type !== 'post' && settings.taxonomy && settings.term) await exec(client, `${wp} post term set ${id} ${shellQuote(settings.taxonomy)} ${shellQuote(settings.term)}`);
      // Изображение записи (featured): обложка | картинка главного экрана | не ставить. Повтор — без дублей в медиатеке.
      const featuredRole = settings.featured === 'none' ? null : settings.featured === 'hero' ? 'hero' : 'cover';
      const featured = featuredRole && images.find((image) => image.role === featuredRole && image.type !== 'image/svg+xml');
      if (featured) {
        const imported = await importOnce(client, wp, { path: file(featured), postId: id, existingId: existing, hashKey: '_amp_featured_hash', extra: ' --featured_image' });
        if (!imported.reused) await exec(client, `${wp} post meta update ${id} _amp_featured_hash ${shellQuote(imported.hash)}`);
      }
      // Адрес — из WordPress (постоянные ссылки сайта), а не собранный из домена.
      const link = await exec(client, `${wp} post list --post__in=${id} --post_type=${shellQuote(type)} --post_status=any --field=url`);
      const content = await exec(client, `${wp} post get ${id} --field=post_content`, { limit: 2 * 1024 * 1024 });
      const url = link.code === 0 ? link.stdout.trim().split('\n').find((line) => /^https?:\/\//.test(line.trim()))?.trim() : '';
      return { url: url || articleUrl(site, article.slug), remoteId: `wp:${id}`, path: `wp:${id}`, updated: Boolean(existing),
        checksum: checksum(content.code === 0 ? content.stdout : heroHtml + article.html) };
    } finally {
      await exec(client, `rm -rf ${shellQuote(temp)}`).catch(() => {});
    }
  },
  // Удаление — в корзину WordPress (восстанавливается из админки). Только запись с нашей пометкой amp_id.
  async remove(client, ctx) {
    const wp = wpCommand(ctx);
    const id = await ownWpPost(client, ctx);
    if (!id) return { removed: false, missing: true };
    const result = await exec(client, `${wp} post delete ${id}`);
    if (result.code !== 0) throw new SshError(`WordPress не удалил запись. ${result.stderr.slice(0, 300)}`.trim(), 502);
    return { removed: true };
  },
  // Только картинки: изображение записи и картинка в начале текста; остальной текст (и правки редактора) не трогаем.
  async images(client, ctx) {
    const { article, site, images, settings } = ctx;
    const wp = wpCommand(ctx);
    const id = await ownWpPost(client, ctx);
    if (!id) throw new SshError('Записи статьи на сайте нет — опубликуйте статью заново.', 404);
    const root = normalizeRoot(site.webRoot);
    const temp = await serviceDir(client, 'tmp', root);
    const file = (image) => ({ file: `${temp}/${imageName(image)}`, bytes: image.bytes });
    try {
      await upload(client, images.map((image) => ({ path: `${temp}/${imageName(image)}`, bytes: image.bytes })));
      const featuredRole = settings.featured === 'none' ? null : settings.featured === 'hero' ? 'hero' : 'cover';
      const featured = featuredRole && images.find((image) => image.role === featuredRole && image.type !== 'image/svg+xml');
      if (featured) {
        const imported = await importOnce(client, wp, { path: file(featured), postId: id, existingId: id, hashKey: '_amp_featured_hash', extra: ' --featured_image' });
        if (!imported.reused) await exec(client, `${wp} post meta update ${id} _amp_featured_hash ${shellQuote(imported.hash)}`);
      }
      const before = await exec(client, `${wp} post get ${id} --field=post_content`, { limit: 2 * 1024 * 1024 });
      let content = before.code === 0 ? before.stdout.replace(/\n$/, '') : '';
      const hero = images.find((image) => image.role === 'hero' && image.type !== 'image/svg+xml');
      if (settings.heroInContent === 'yes' && hero && content) {
        const imported = await importOnce(client, wp, { path: file(hero), existingId: id, hashKey: '_amp_hero_hash' });
        const heroUrl = imported.reused ? await metaGet(client, wp, id, '_amp_hero_url') : imported.id ? (await exec(client, `${wp} post get ${imported.id} --field=guid`)).stdout.trim() : '';
        if (!imported.reused && /^https?:\/\//.test(heroUrl)) {
          const block = `<p class="amp-hero"><img src="${escapeHtml(heroUrl)}" alt="${escapeHtml(article.title)}"></p>\n`;
          const next = /^<p class="amp-hero">[\s\S]*?<\/p>\n?/.test(content) ? content.replace(/^<p class="amp-hero">[\s\S]*?<\/p>\n?/, () => block) : block + content;
          await upload(client, [{ path: `${temp}/content.html`, bytes: Buffer.from(next) }]);
          const saved = await exec(client, `${wp} post update ${id} ${shellQuote(temp + '/content.html')}`, { timeout: 60_000 });
          if (saved.code !== 0) throw new SshError(`WordPress не обновил картинку в тексте. ${saved.stderr.slice(0, 300)}`.trim(), 502);
          await exec(client, `${wp} post meta update ${id} _amp_hero_hash ${shellQuote(imported.hash)}`);
          await exec(client, `${wp} post meta update ${id} _amp_hero_url ${shellQuote(heroUrl)}`);
          return { content: next, previous: content };
        }
      }
      return { content, previous: content };
    } finally {
      await exec(client, `rm -rf ${shellQuote(temp)}`).catch(() => {});
    }
  },
  async status(client, ctx) {
    const id = /^wp:(\d+)$/.exec(ctx.article.remoteId || '')?.[1];
    if (!id) return { exists: false };
    const content = await exec(client, `${wpCommand(ctx)} post get ${id} --field=post_content`, { limit: 2 * 1024 * 1024 });
    return content.code === 0 ? { exists: true, checksum: checksum(content.stdout) } : { exists: false };
  },
  async ping(client, ctx) {
    const version = await exec(client, `${wpCommand(ctx)} core version`);
    if (version.code !== 0) throw new SshError('WP-CLI не ответил: проверьте путь к wp и корень сайта.', 502);
    if (ctx.target.type === 'wp-cpt-existing') {
      const types = await exec(client, `${wpCommand(ctx)} post-type list --format=json --fields=name`);
      if (types.code === 0 && !String(types.stdout).includes(`"${ctx.settings.postType}"`)) throw new SshError(`Тип записей ${ctx.settings.postType} на сайте не найден.`, 400);
    }
    const note = `WordPress ${version.stdout.trim()} отвечает.`;
    // Адрес сайта в WordPress должен совпадать с доменом проекта, иначе это другая копия или сайт переехал.
    const home = await exec(client, `${wpCommand(ctx)} option get home`);
    const host = URL.parse(home.stdout.trim().split('\n').at(-1) || '')?.hostname?.toLowerCase().replace(/^www\./, '') || '';
    const domain = hostOf(ctx.site.domain).replace(/^www\./, '');
    if (home.code === 0 && host && domain && host !== domain) {
      return { note, warning: `WordPress в этой папке отвечает как ${host}, а домен проекта — ${domain}. Похоже, сайт переехал или указана не та копия (корень сайта / путь к WP-CLI). Статьи уйдут на ${host}.` };
    }
    return note;
  },
};

// ——— HTTP с подписью (REST плагина, приёмник хука): только публичные адреса, стандартные порты, без редиректов ———
export function guardedRequest({ method = 'POST', url, headers = {}, body, timeout = 60_000, limit = 1024 * 1024 }) {
  const address = URL.parse(url);
  if (!address || !['https:', 'http:'].includes(address.protocol) || address.username || address.password) return Promise.reject(new SshError('Недопустимый адрес.', 400));
  if (address.port && !['80', '443'].includes(address.port)) return Promise.reject(new SshError('Разрешены только стандартные порты 80 и 443.', 400));
  if (!publicHostname(address.hostname)) return Promise.reject(new SshError('Адрес ведёт на служебный хост.', 400));
  return new Promise((resolve, reject) => {
    const module = address.protocol === 'https:' ? https : http;
    const req = module.request(address, { method, headers, lookup: guardedLookup, timeout, agent: false }, (res) => {
      const parts = [];
      let length = 0;
      res.on('data', (part) => { length += part.length; if (length > limit) { req.destroy(); reject(new SshError('Ответ сайта слишком большой.', 502)); } else parts.push(part); });
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString('utf8') }));
    });
    req.on('timeout', () => { req.destroy(); reject(new SshError('Сайт не ответил вовремя.', 504)); });
    req.on('error', (error) => reject(new SshError(error.code === 'EPRIVATE' ? error.message : 'Сайт недоступен из сети сервера.', 502)));
    req.end(body);
  });
}

async function signedCall(ctx, method, url, payload, route) {
  if (!ctx.secret) throw new SshError('Не сохранён секрет (токен) для подписи запросов.', 400);
  const body = method === 'GET' ? undefined : JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = newNonce();
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'amp-content', 'X-AMP-Timestamp': String(timestamp), 'X-AMP-Nonce': nonce,
    'X-AMP-Signature': sign(ctx.secret, { timestamp, nonce, method, route, body: body ?? '' }) };
  const response = await (ctx.http || guardedRequest)({ method, url, headers, body });
  const data = lastJson(response.text);
  if (response.status === 401 || response.status === 403) throw new SshError('Сайт отклонил подпись запроса: проверьте токен (секрет) в настройках цели и плагина/приёмника.', 502);
  if (response.status === 404 && method === 'GET' && route.startsWith('/articles/')) return { exists: false };
  if (response.status < 200 || response.status >= 300 || !data) throw new SshError(`Сайт вернул ошибку (HTTP ${response.status}). ${clipText(data?.error || data?.message || '')}`.trim(), 502);
  return data;
}
const clipText = (text) => String(text || '').slice(0, 300);

// ——— wp-plugin: REST плагина AMP Content (HMAC) или WP-CLI `wp amp-content` ———
// Настройки картинок WordPress для плагина: изображение записи и картинка главного экрана в тексте.
const wpImageOptions = (settings) => ({ featured: ['hero', 'none'].includes(settings.featured) ? settings.featured : 'cover', heroInContent: settings.heroInContent === 'yes' });
const restBase = (ctx) => String(ctx.settings.restUrl || '').replace(/\/+$/, '');
const oldPlugin = () => new SshError('Плагин AMP Content на сайте старой версии: обновите его до 1.1 (архив — в «Доступы и настройки» → «Цель публикации»).', 502);
async function pluginCall(client, ctx, method, route, payload, command, input) {
  if (ctx.settings.transport === 'rest') {
    try { return await signedCall(ctx, method, `${restBase(ctx)}${route}`, payload, route); } catch (error) {
      if (/HTTP 404/.test(error.message)) throw oldPlugin();
      throw error;
    }
  }
  const root = normalizeRoot(ctx.site.webRoot);
  const temp = await serviceDir(client, 'tmp', root);
  try {
    let argument = input;
    if (payload) {
      const paths = Object.fromEntries(ctx.images.map((image) => [image.role, `${temp}/${imageName(image)}`]));
      await upload(client, [...ctx.images.map((image) => ({ path: paths[image.role], bytes: image.bytes })),
        { path: `${temp}/payload.json`, bytes: Buffer.from(JSON.stringify(payloadOf(ctx.article, ctx.site, ctx.images, { inline: false, paths, options: wpImageOptions(ctx.settings) }))) }]);
      argument = `${temp}/payload.json`;
    }
    const result = await exec(client, `${wpCommand(ctx)} amp-content ${command} ${shellQuote(argument)}`, { timeout: 90_000 });
    const answer = lastJson(result.stdout);
    if (/is not a registered subcommand|not a registered wp command/i.test(result.stderr + result.stdout)) throw oldPlugin();
    if (result.code !== 0 || !answer) throw new SshError(`Плагин AMP Content не выполнил запрос. ${clipText(result.stderr || result.stdout)}`.trim(), 502);
    return answer;
  } finally {
    await exec(client, `rm -rf ${shellQuote(temp)}`).catch(() => {});
  }
}
const wpPlugin = {
  async publish(client, ctx) {
    const { article, site, images } = ctx;
    if (ctx.settings.transport === 'rest') {
      const answer = await signedCall(ctx, 'POST', `${restBase(ctx)}/articles`, payloadOf(article, site, images, { options: wpImageOptions(ctx.settings) }), '/articles');
      return { url: answer.url, remoteId: `wp:${answer.id}`, path: `wp:${answer.id}`, updated: answer.created === false, checksum: answer.checksum || checksum(article.html) };
    }
    const root = normalizeRoot(site.webRoot);
    const temp = await serviceDir(client, 'tmp', root);
    try {
      const paths = Object.fromEntries(images.map((image) => [image.role, `${temp}/${imageName(image)}`]));
      await upload(client, [...images.map((image) => ({ path: paths[image.role], bytes: image.bytes })),
        { path: `${temp}/payload.json`, bytes: Buffer.from(JSON.stringify(payloadOf(article, site, images, { inline: false, paths, options: wpImageOptions(ctx.settings) }))) }]);
      const result = await exec(client, `${wpCommand(ctx)} amp-content publish ${shellQuote(`${temp}/payload.json`)}`, { timeout: 90_000 });
      const answer = lastJson(result.stdout);
      if (result.code !== 0 || !answer?.id) throw new SshError(`Плагин AMP Content не сохранил статью. ${clipText(result.stderr || result.stdout)}`.trim(), 502);
      return { url: answer.url, remoteId: `wp:${answer.id}`, path: `wp:${answer.id}`, updated: answer.created === false, checksum: answer.checksum || checksum(article.html) };
    } finally {
      await exec(client, `rm -rf ${shellQuote(temp)}`).catch(() => {});
    }
  },
  // Удаление (в корзину) и только картинки — с версии плагина 1.1. Старый плагин отвечает 404 на новые маршруты.
  async remove(client, ctx) {
    const id = ctx.article.id;
    const answer = await pluginCall(client, ctx, 'DELETE', `/articles/${id}`, null, 'delete', id);
    return answer.exists === false ? { removed: false, missing: true } : { removed: Boolean(answer.removed) };
  },
  async images(client, ctx) {
    const { article, site, images } = ctx;
    const payload = payloadOf(article, site, images, { options: wpImageOptions(ctx.settings) });
    const answer = await pluginCall(client, ctx, 'POST', `/articles/${article.id}/images`, payload, 'images', payload);
    if (answer.exists === false) throw new SshError('Записи статьи на сайте нет — опубликуйте статью заново.', 404);
    return { checksum: answer.checksum || null, changed: Boolean(answer.changed) };
  },
  async status(client, ctx) {
    const id = ctx.article.id;
    if (ctx.settings.transport === 'rest') return signedCall(ctx, 'GET', `${restBase(ctx)}/articles/${encodeURIComponent(id)}`, null, `/articles/${id}`);
    const result = await exec(client, `${wpCommand(ctx)} amp-content status ${shellQuote(id)}`);
    return lastJson(result.stdout) || { exists: false };
  },
  async ping(client, ctx) {
    const answer = ctx.settings.transport === 'rest' ? await signedCall(ctx, 'GET', `${restBase(ctx)}/ping`, null, '/ping') : lastJson((await exec(client, `${wpCommand(ctx)} amp-content ping`)).stdout);
    if (!answer?.ok) throw new SshError('Плагин AMP Content не ответил: установлен и активирован ли он?', 502);
    return `Плагин AMP Content ${answer.version || ''} отвечает.`.replace('  ', ' ');
  },
};

// ——— hook: `<command> publish|status|ping` со stdin JSON по SSH или POST на приёмник (HMAC) ———
async function hookCall(client, ctx, action, input) {
  if (ctx.settings.transport === 'http') return signedCall(ctx, 'POST', ctx.settings.url, { action, ...input }, 'hook');
  const result = await exec(client, `${ctx.settings.command} ${action}`, { timeout: 90_000, stdin: JSON.stringify(input), limit: 1024 * 1024 });
  const answer = lastJson(result.stdout);
  if (result.code !== 0 || !answer) throw new SshError(`Хук «${action}» завершился с ошибкой (код ${result.code}). ${clipText(answer?.error || result.stderr)}`.trim(), 502);
  return answer;
}
const hook = {
  async publish(client, ctx) {
    const payload = payloadOf(ctx.article, ctx.site, ctx.images);
    const answer = await hookCall(client, ctx, 'publish', ctx.settings.transport === 'http' ? { article: payload } : payload);
    // Относительный адрес (/blog/slug/) дополняем доменом сайта; иное — ошибка контракта.
    let url = String(answer.url || '').trim();
    if (url.startsWith('/') && !url.startsWith('//')) url = `${originOf(ctx.site.domain)}${url}`;
    if (!/^https?:\/\/[^/\s]+/i.test(url)) throw new SshError('Хук не вернул адрес опубликованной статьи (url — полный адрес или путь от корня сайта).', 502);
    return { url, remoteId: String(answer.remoteId ?? ''), path: String(answer.remoteId ?? ''), updated: answer.created === false, checksum: answer.checksum || checksum(payload.content) };
  },
  async remove(client, ctx) {
    let answer;
    try { answer = await hookCall(client, ctx, 'delete', { ampId: ctx.article.id, remoteId: ctx.article.remoteId || '' }); } catch (error) {
      if (/unknown action/i.test(error.message)) throw new SshError('Хук не умеет удалять статьи: добавьте в приёмник действие delete (новая версия — в «Цель публикации»).', 502);
      throw error;
    }
    if (answer.error) throw new SshError(`Хук не удалил статью: ${clipText(answer.error)}`, 502);
    return answer.exists === false ? { removed: false, missing: true } : { removed: answer.removed !== false };
  },
  async status(client, ctx) {
    const answer = await hookCall(client, ctx, 'status', { ampId: ctx.article.id, remoteId: ctx.article.remoteId || '' });
    if (!answer.exists) return { exists: false };
    return { exists: true, checksum: answer.checksum || (answer.content !== undefined ? checksum(answer.content) : '') };
  },
  async ping(client, ctx) {
    const answer = await hookCall(client, ctx, 'ping', {});
    if (!answer.ok) throw new SshError('Хук не ответил на ping.', 502);
    return 'Хук отвечает.';
  },
};

export const adapters = { 'wp-posts': wpCli, 'wp-cpt-existing': wpCli, 'wp-plugin': wpPlugin, 'modx-parent': modxParent, 'static-dir': staticDir, hook };

// Цель сайта: явная (site.target) или по старому полю cms.
export const resolveTarget = (site, ssh) => (site.target && site.target.type !== undefined ? site.target : migrateCms(site.cms, ssh?.settings, site.articlesPath));
// Для MODX/WP настройки раньше лежали в SSH-подключении — берём их как запасные.
const mergedSettings = (target, ssh) => {
  const fallback = Object.fromEntries(['parentId', 'templateId', 'coverTv', 'php', 'wp'].filter((name) => ssh?.settings?.[name]).map((name) => [name, ssh.settings[name]]));
  return { ...fallback, ...target.settings };
};

// Куда уйдёт публикация (без учёта демо-блокировки — её добавляет api.mjs).
export function publishTarget(site, ssh, secret = site.targetSecret) {
  const target = resolveTarget(site, ssh);
  if (dryRunForced()) return { mode: 'dry-run', reason: 'Включена тестовая публикация (SEO_PUBLISH_DRY_RUN=1).' };
  if (!target.type) return { mode: 'dry-run', reason: 'Цель публикации не настроена — статья сохранится как тестовая публикация.' };
  if (httpTransport(target)) {
    const url = URL.parse(target.type === 'hook' ? target.settings.url : target.settings.restUrl);
    if (!url) return { mode: 'dry-run', reason: 'Не указан адрес приёмника — статья сохранится как тестовая публикация.' };
    if (!secret) return { mode: 'dry-run', reason: 'Не сохранён токен для подписи запросов — статья сохранится как тестовая публикация.' };
    return { mode: 'http', host: url.hostname, targetType: target.type };
  }
  if (!ssh?.secret || !ssh.settings?.host) return { mode: 'dry-run', reason: 'SSH не подключён — статья сохранится как тестовая публикация.' };
  if (!site.webRoot && target.type !== 'hook') return { mode: 'dry-run', reason: 'Не указан корень сайта — статья сохранится как тестовая публикация.' };
  return { mode: 'ssh', host: ssh.settings.host, targetType: target.type };
}

async function withTarget({ site, ssh, secret, http: transport, project, article, images = [], list = [] }, action) {
  const target = resolveTarget(site, ssh);
  const adapter = adapters[target.type];
  if (!adapter) throw new SshError('Цель публикации не настроена.', 400);
  // Текст статьи ещё раз проходит санитайзер: в базе могут лежать версии, сохранённые до исправлений нормализации.
  article = { ...article, html: sanitizeHtml(article.html || '') };
  const ctx = { article, site, project, images, list, target, settings: mergedSettings(target, ssh), secret: secret ?? site.targetSecret, http: transport };
  if (httpTransport(target)) return action(adapter, null, ctx);
  if (!ssh?.secret || !ssh.settings?.host) throw new SshError('SSH не настроен: заполните хост, пользователя и ключ или пароль.', 400);
  return withSsh(ssh.settings, ssh.secret, (client) => action(adapter, client, ctx));
}

// ssh: {settings, secret} или null. Без цели/SSH, при SEO_PUBLISH_DRY_RUN=1 или forceDryRun — тестовая публикация.
// article.remoteId/checksum — прошлая публикация: если на сайте текст правили (checksum другой), без force не перезаписываем.
export async function publishArticle({ article, site, project, images, ssh, secret, http: transport, dataDir, forceDryRun = false, force = false, list = [] }) {
  const destination = publishTarget(site, ssh, secret ?? site.targetSecret);
  if (forceDryRun || destination.mode === 'dry-run') return dryRun({ article, site, project, images, dataDir });
  return withTarget({ site, ssh, secret, http: transport, project, article, images, list }, async (adapter, client, ctx) => {
    if (!force && article.remoteId && article.checksum && adapter.status) {
      const state = await adapter.status(client, ctx);
      if (state.exists && state.checksum && state.checksum !== article.checksum) throw new SiteChangedError();
    }
    const result = await adapter.publish(client, ctx);
    return { mode: destination.mode, url: result.url, path: result.path, updated: Boolean(result.updated), remoteId: result.remoteId, checksum: result.checksum, ...(result.note ? { note: result.note } : {}) };
  });
}

// Удаление статьи с сайта: { removed, missing? }. Чужие записи адаптеры не удаляют.
export async function removeArticle(options) {
  return withTarget(options, async (adapter, client, ctx) => {
    if (!adapter.remove) throw new SshError('Эта цель публикации не умеет удалять статьи.', 400);
    return adapter.remove(client, ctx);
  });
}

// Только картинки на сайт. Адаптер без images() — полная публикация (с защитой от перезаписи правок на сайте).
// Ответ: { checksum } — новый checksum текста или null, если текст на сайте правили и метку менять нельзя.
export async function pushImages(options) {
  return withTarget(options, async (adapter, client, ctx) => {
    const article = options.article;
    if (adapter.images) {
      const result = await adapter.images(client, ctx);
      if (result.content !== undefined) {
        const untouched = !article.checksum || checksum(result.previous ?? result.content) === article.checksum || result.previous === undefined;
        return { checksum: untouched ? checksum(result.content) : null };
      }
      return { checksum: result.changed ? null : result.checksum };
    }
    if (article.remoteId && article.checksum && adapter.status) {
      const state = await adapter.status(client, ctx);
      if (state.exists && state.checksum && state.checksum !== article.checksum) throw new SiteChangedError();
    }
    const result = await adapter.publish(client, ctx);
    return { checksum: result.checksum, url: result.url, remoteId: result.remoteId };
  });
}

// Сверка с сайтом: { exists, changed }.
export async function siteState(options) {
  return withTarget(options, async (adapter, client, ctx) => {
    const state = await adapter.status(client, ctx);
    return { exists: Boolean(state.exists), changed: Boolean(state.exists && state.checksum && options.article.checksum && state.checksum !== options.article.checksum) };
  });
}

// Сверка нескольких статей за одно подключение: [{ id, exists, changed, error? }]. Статья без remoteId — сразу «нет на сайте».
export async function siteStates(options, articles) {
  if (!articles.length) return [];
  return withTarget({ ...options, article: articles[0] }, async (adapter, client, ctx) => {
    const result = [];
    for (const article of articles) {
      if (!article.remoteId && !['wp-plugin', 'hook', 'static-dir'].includes(ctx.target.type)) { result.push({ id: article.id, exists: false, changed: false }); continue; }
      try {
        const state = await adapter.status(client, { ...ctx, article: { ...article, html: sanitizeHtml(article.html || '') } });
        result.push({ id: article.id, exists: Boolean(state.exists), changed: Boolean(state.exists && state.checksum && article.checksum && state.checksum !== article.checksum) });
      } catch (error) {
        result.push({ id: article.id, exists: null, changed: false, error: clipText(error.message || 'ошибка проверки') });
      }
    }
    return result;
  });
}

// Ответ: { note, warning? } (адаптер может вернуть строку — это note).
export const pingTarget = (options) => withTarget({ ...options, article: options.article || { id: '', slug: '' } }, async (adapter, client, ctx) => {
  const result = await adapter.ping(client, ctx);
  return typeof result === 'string' ? { note: result } : result;
});
