// Автоопределение цели публикации по SSH: CMS, типы записей WP, разделы MODX, каталоги статических статей, разделы из sitemap.
import { posix } from 'node:path';
import { exec, normalizeRoot, readRemote, serviceDir, upload, withSsh } from './ssh.mjs';
import { shellQuote } from './util.mjs';

const sectionAliases = ['blog', 'stati', 'statyi', 'articles', 'article', 'news', 'novosti', 'poleznoe', 'poleznoe-info', 'info', 'journal', 'zhurnal'];
const articleWords = /stat|article|blog|polezn|journal|zhurnal|news|novost|stati|статьи|блог|полезн|журнал/i;
const articleOnly = /stat|article|blog|polezn|journal|zhurnal|статьи|статья|блог|полезн|журнал/i;
const busyWords = /новост|news|акци|sale|скидк|портфол|portfolio|проект|project|отзыв|review|ваканс|vacanc|event|событ|кейс|case|товар|product|услуг|service/i;
export const plural = (count, one, few, many) => {
  const mod10 = count % 10; const mod100 = count % 100;
  return `${count} ${mod10 === 1 && mod100 !== 11 ? one : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many}`;
};
const parseJson = (text, fallback) => { try { return JSON.parse(String(text || '').trim().split('\n').filter((line) => /^[[{]/.test(line.trim())).at(-1) || ''); } catch { return fallback; } };

export const modxDetectScript = `<?php
// Поиск разделов статей MODX (только чтение). Удаляется сразу после выполнения.
$data = json_decode(base64_decode($argv[1] ?? ''), true);
define('MODX_API_MODE', true);
$root = rtrim($data['webRoot'], '/');
if (is_file($root . '/config.core.php')) include $root . '/config.core.php';
if (!defined('MODX_CORE_PATH')) define('MODX_CORE_PATH', $root . '/core/');
require_once MODX_CORE_PATH . 'model/modx/modx.class.php';
$modx = new modX();
$modx->initialize('web');
$out = array();
$query = $modx->newQuery('modResource');
$query->where(array('alias:IN' => $data['aliases'], 'deleted' => 0));
$query->limit(20);
foreach ($modx->getIterator('modResource', $query) as $resource) {
  $id = $resource->get('id');
  $child = $modx->getObject('modResource', array('parent' => $id, 'deleted' => 0));
  $out[] = array('id' => $id, 'pagetitle' => $resource->get('pagetitle'), 'alias' => $resource->get('alias'),
    'children' => $modx->getCount('modResource', array('parent' => $id, 'deleted' => 0)), 'templateId' => $child ? (int)$child->get('template') : 0);
}
echo json_encode($out);
`;

// Разделы по списку URL (sitemap / анализ): первый сегмент пути, ≥3 страницы глубже него.
export function sectionsFromUrls(urls) {
  const counts = new Map();
  for (const url of urls) {
    const path = URL.parse(url)?.pathname || '';
    const parts = path.split('/').filter(Boolean);
    if (parts.length < 2) continue;
    const key = `/${parts[0]}/`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts].filter(([, count]) => count >= 3).map(([path, count]) => ({ path, count }))
    .sort((a, b) => Number(articleWords.test(b.path)) - Number(articleWords.test(a.path)) || b.count - a.count).slice(0, 10);
}

// Каталоги с ≥3 статьями: dir/<slug>/index.html или dir/<slug>.html.
export function staticDirsFromFiles(files) {
  const groups = new Map();
  for (const file of files) {
    const path = file.replace(/^\.\//, '/');
    const parts = path.split('/').filter(Boolean);
    let dir;
    if (parts.at(-1) === 'index.html' && parts.length >= 3) dir = `/${parts.slice(0, -2).join('/')}/`;
    else if (parts.at(-1) !== 'index.html' && parts.length >= 2) dir = `/${parts.slice(0, -1).join('/')}/`;
    if (!dir) continue;
    const group = groups.get(dir) || { dir, pages: 0, sample: path };
    group.pages += 1;
    groups.set(dir, group);
  }
  return [...groups.values()].filter((group) => group.pages >= 3)
    .sort((a, b) => Number(articleWords.test(b.dir)) - Number(articleWords.test(a.dir)) || b.pages - a.pages).slice(0, 10);
}

async function findRoot(client, site) {
  if (site.webRoot) return { webRoot: normalizeRoot(site.webRoot), detected: false };
  const domain = site.domain || 'example.invalid';
  const candidates = ['~/public_html', '~/www', '~/htdocs', `~/${domain}/public_html`, `~/${domain}`, `~/domains/${domain}/public_html`, `/var/www/${domain}/public_html`, `/var/www/${domain}`, '/var/www/html'];
  const script = candidates.map((dir) => `d=${dir.startsWith('~/') ? `"$HOME"/${shellQuote(dir.slice(2))}` : shellQuote(dir)}; [ -f "$d/index.php" -o -f "$d/index.html" ] && { cd "$d" && pwd; exit 0; }`).join('\n');
  const result = await exec(client, `${script}\nexit 0`);
  const found = result.stdout.trim().split('\n')[0];
  return { webRoot: found && found.startsWith('/') ? found : '', detected: Boolean(found) };
}

async function detectWordpress(client, root, wpPath, notes) {
  const wp = `${shellQuote(wpPath || 'wp')} --path=${shellQuote(root)}`;
  const version = await exec(client, `${wp} core version`);
  if (version.code !== 0) { notes.push('WP-CLI недоступен — типы записей не прочитаны. Укажите путь к wp в настройках SSH или выберите цель вручную.'); return { postTypes: [], categories: [], plugin: '' }; }
  const types = parseJson((await exec(client, `${wp} post-type list --public=1 --format=json --fields=name,label`)).stdout, []);
  const postTypes = [];
  for (const type of types.filter((item) => !['attachment', 'page'].includes(item.name)).slice(0, 12)) {
    const count = await exec(client, `${wp} post list --post_type=${shellQuote(type.name)} --post_status=publish --format=count`);
    const item = { name: type.name, label: type.label || type.name, count: Number(count.stdout.trim()) || 0 };
    if (type.name !== 'post' && articleWords.test(`${type.name} ${type.label}`)) {
      const taxonomies = parseJson((await exec(client, `${wp} taxonomy list --object_type=${shellQuote(type.name)} --format=json --fields=name,label`)).stdout, []);
      item.taxonomies = taxonomies.filter((tax) => tax.name && !['post_format'].includes(tax.name)).map((tax) => ({ name: tax.name, label: tax.label || tax.name }));
    }
    postTypes.push(item);
  }
  const categories = parseJson((await exec(client, `${wp} term list category --format=json --fields=name,slug,count --orderby=count --order=desc --number=5`)).stdout, []);
  const active = await exec(client, `${wp} plugin is-active amp-content`);
  const installed = active.code === 0 ? 0 : (await exec(client, `${wp} plugin is-installed amp-content`)).code;
  return { postTypes, categories, plugin: active.code === 0 ? 'active' : installed === 0 ? 'installed' : '', version: version.stdout.trim() };
}

function wordpressCandidates({ postTypes, categories, plugin }, sections) {
  const post = postTypes.find((item) => item.name === 'post') || { count: 0 };
  const catNames = categories.filter((item) => item.count > 0).map((item) => `${item.name} (${item.count})`);
  const busy = post.count > 0 && categories.some((item) => item.count > 0 && busyWords.test(`${item.name} ${item.slug}`) && !articleOnly.test(`${item.name} ${item.slug}`));
  const sectionSlug = (sections.find((item) => articleOnly.test(item.path))?.path || '/stati/').replace(/\//g, '') || 'stati';
  const candidates = [];
  candidates.push({
    type: 'wp-posts', settings: {}, title: 'Стандартные записи WordPress (post)', recommended: false, stats: { posts: post.count },
    why: post.count ? [`Записей типа post: ${post.count}${catNames.length ? `; рубрики: ${catNames.join(', ')}` : ''}.`, busy ? 'Похоже, post уже занят темой под другое (новости/акции/портфолио) — статьи смешаются с ними.' : 'Похоже, post используется под статьи — можно публиковать туда.']
      : ['Записей типа post нет — тип свободен.'],
  });
  for (const type of postTypes.filter((item) => item.name !== 'post' && articleWords.test(`${item.name} ${item.label}`))) {
    const taxonomy = type.taxonomies?.[0];
    candidates.push({ type: 'wp-cpt-existing', settings: { postType: type.name, ...(taxonomy ? { taxonomy: taxonomy.name } : {}) }, title: `Существующий тип записей «${type.label}»`, recommended: false, stats: { posts: type.count },
      why: [type.count ? `На сайте уже есть тип записей ${type.name} (${plural(type.count, 'запись', 'записи', 'записей')}) — статьи встанут в его раздел и шаблон.`
        : `Тип записей ${type.name} подходит по названию, но записей в нём нет — проверьте, что тема его выводит.`,
      ...(taxonomy ? [`Таксономия: ${taxonomy.label} (${taxonomy.name}) — термин укажите в форме.`] : [])] });
  }
  candidates.push({ type: 'wp-plugin', settings: { transport: 'cli', sectionSlug }, title: 'Отдельный раздел через плагин AMP Content', recommended: false, stats: {},
    why: [plugin === 'active' ? 'Плагин AMP Content уже активен.' : plugin === 'installed' ? 'Плагин AMP Content установлен, но не активирован.' : 'Нужно установить плагин AMP Content (amp-content.zip).',
      `Статьи получат свой раздел /${sectionSlug}/ и защищённые поля, тема и post не затрагиваются.`] });
  const pick = busy ? candidates.find((item) => item.type === 'wp-cpt-existing' && item.stats.posts > 0) || candidates.find((item) => item.type === 'wp-plugin')
    : plugin === 'active' ? candidates.find((item) => item.type === 'wp-plugin') : candidates[0];
  pick.recommended = true;
  return candidates;
}

async function detectModx(client, root, php, notes) {
  const temp = await serviceDir(client, 'tmp', root);
  try {
    await upload(client, [{ path: `${temp}/detect.php`, bytes: Buffer.from(modxDetectScript) }]);
    const payload = Buffer.from(JSON.stringify({ webRoot: root, aliases: sectionAliases })).toString('base64');
    const result = await exec(client, `${shellQuote(php || 'php')} ${shellQuote(`${temp}/detect.php`)} ${shellQuote(payload)}`, { timeout: 30_000 });
    const list = parseJson(result.stdout, null);
    if (result.code !== 0 || !Array.isArray(list)) { notes.push('Не удалось прочитать дерево ресурсов MODX — укажите ID раздела вручную.'); return []; }
    return list.sort((a, b) => b.children - a.children);
  } finally {
    await exec(client, `rm -rf ${shellQuote(temp)}`).catch(() => {});
  }
}

export async function detectTarget({ site, ssh, crawlPages = [] }) {
  return withSsh(ssh.settings, ssh.secret, async (client) => {
    const notes = [];
    const { webRoot, detected } = await findRoot(client, site);
    const result = { cms: 'unknown', webRoot, webRootDetected: detected, candidates: [], postTypes: [], modxParents: [], staticDirs: [], sitemapSections: [], notes };
    if (!webRoot) { notes.push('Корень сайта не найден — укажите его в настройках.'); return result; }
    const sitemap = await readRemote(client, posix.join(webRoot, 'sitemap.xml')).catch(() => null);
    const urls = [...(sitemap ? sitemap.toString('utf8').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g) : [])].map((match) => match[1]);
    result.sitemapSections = sectionsFromUrls([...urls, ...crawlPages.filter((page) => page.kind === 'article').map((page) => page.url)]);
    const marks = await exec(client, `cd ${shellQuote(webRoot)} && { [ -f wp-config.php ] && echo cms:wordpress; [ -f config.core.php -o -d core/model/modx ] && echo cms:modx; true; }`);
    if (marks.stdout.includes('cms:wordpress')) {
      result.cms = 'wordpress';
      const wp = await detectWordpress(client, webRoot, site.target?.settings?.wp || ssh.settings.wp, notes);
      result.postTypes = wp.postTypes;
      result.candidates = wordpressCandidates(wp, result.sitemapSections);
    } else if (marks.stdout.includes('cms:modx')) {
      result.cms = 'modx';
      result.modxParents = await detectModx(client, webRoot, site.target?.settings?.php || ssh.settings.php, notes);
      result.candidates = result.modxParents.slice(0, 5).map((parent, index) => ({
        type: 'modx-parent', settings: { parentId: String(parent.id), ...(parent.templateId ? { templateId: String(parent.templateId) } : {}) },
        title: `Раздел «${parent.pagetitle}» (/${parent.alias}/)`, recommended: index === 0, stats: { children: parent.children },
        why: [`Ресурс ${parent.id}, вложенных страниц: ${parent.children}.`, parent.templateId ? `Шаблон статей берём как у существующих: ${parent.templateId}.` : 'Шаблон укажите вручную.'],
      }));
      if (!result.candidates.length) {
        notes.push('Разделов статей (blog, stati, articles, news, poleznoe) не нашлось — укажите ID раздела-родителя вручную.');
        result.candidates.push({ type: 'modx-parent', settings: {}, title: 'MODX · раздел-родитель (укажите ID)', recommended: true, stats: {},
          why: ['Откройте дерево ресурсов в админке MODX, выберите раздел для статей и впишите его ID в форму.'] });
      }
    } else {
      result.cms = 'static';
      const files = await exec(client, `cd ${shellQuote(webRoot)} && find . -maxdepth 4 -type f -name '*.html' -not -path '*/.*' -not -path './node_modules/*' | head -3000`);
      result.staticDirs = staticDirsFromFiles(files.stdout.split('\n').filter(Boolean).sort());
      result.candidates = result.staticDirs.slice(0, 5).map((dir, index) => ({
        type: 'static-dir', settings: { dir: dir.dir, templateFrom: dir.sample }, title: `Каталог ${dir.dir}`, recommended: index === 0, stats: { pages: dir.pages },
        why: [`В каталоге ${plural(dir.pages, 'похожая страница', 'похожие страницы', 'похожих страниц')} — шаблон берём с ${dir.sample}.`],
      }));
      if (!result.candidates.length) {
        const fallback = result.sitemapSections[0]?.path || site.articlesPath || '/blog/';
        result.candidates.push({ type: 'static-dir', settings: { dir: fallback }, title: `Новый каталог ${fallback} со встроенным шаблоном`, recommended: true, stats: {},
          why: ['Похожих статей не нашлось — сервис создаст страницы по своему шаблону.'] });
      }
    }
    result.candidates.push({ type: 'hook', settings: { transport: 'ssh', command: '' }, title: 'Свой хук (для нестандартной CMS)', recommended: false, stats: {},
      why: ['Программист сайта ставит скрипт-приёмник по docs/integration/HOOK_CONTRACT.md.'] });
    return result;
  });
}
