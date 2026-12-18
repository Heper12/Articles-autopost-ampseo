// HTTP API модуля «Статьи для сайта» (только admin) + фоновые задачи: анализ, генерация, публикация.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { validTimeZone, wallMinute } from '../time-zone.mjs';
import { aiConfig } from '../ai-settings.mjs';
import { usageContext } from '../ai-usage.mjs';
import { analyze } from './analysis.mjs';
import { loadKey, seal, unseal } from './crypto.mjs';
import { seoSchema } from './db.mjs';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { imageInfo } from '../media.mjs';
import { publicHostname, safeGet } from './netguard.mjs';
import { applyTemplate, articleUrl, imageName, pingTarget, publishArticle, publishTarget, pushImages, removeArticle, renderPage, sectionPath, SiteChangedError, siteState, siteStates } from './publish.mjs';
import { detectTarget } from './detect.mjs';
import { documentPage } from './markdown.mjs';
import { cmsOf, migrateCms, needsSecret, targetInput, targetLabel } from './targets.mjs';
import { keepSiteLinks, sanitizeHtml } from './sanitize.mjs';
import { createScheduler, nextFreeSlot, upcomingSlots } from './scheduler.mjs';
import { crawl, load, sources } from './sources/index.mjs';
import { topvisorBalance, topvisorProjects } from './sources/topvisor.mjs';
import { cdRoot, exec, listOrRead, normalizeRoot, SshError, withSsh, writeWithBackup } from './ssh.mjs';
import { clip, demoForced, hostOf, nowIso, originOf, parse, shellQuote } from './util.mjs';
import { defaultPalette, effectivePalette, generatorName, imageKey, imagePrompt, makeImages, mergeImageSpec, paletteInput, writeArticle } from './writer.mjs';

export const kinds = ['metrika', 'gsc', 'webmaster', 'topvisor', 'wordstat', 'ssh'];
const settingKeys = {
  metrika: ['counterId'], gsc: ['siteUrl'], webmaster: ['userId', 'hostId'], topvisor: ['userId', 'projectId', 'regionIndexes'], wordstat: ['folderId', 'keyType', 'regions', 'devices'],
  ssh: ['host', 'port', 'username', 'authType', 'parentId', 'templateId', 'coverTv', 'php', 'wp'],
};
const articleStatuses = ['generating', 'review', 'approved', 'publishing', 'published', 'failed', 'rejected'];
const clusterStatuses = ['need_article', 'strengthen', 'covered', 'planned', 'in_review', 'published', 'rejected'];
// Части анализа, из которых строятся темы и ссылки статьи (Метрика на тексты не влияет).
const contentSources = { crawl: 'обход сайта', gsc: 'Search Console', webmaster: 'Вебмастер', topvisor: 'Топвизор', wordstat: 'Вордстат' };
const clusterByArticle = { generating: 'in_review', review: 'in_review', failed: 'in_review', approved: 'planned', publishing: 'planned', published: 'published' };
const targets = ['text', 'images', 'both'];

export function createSeo({ db, transaction, RequestError, readJson, json, dataDir, clock = Date.now, writer = {}, log = console, usage = null, balance = () => null, quota = async () => null }) {
  seoSchema(db);
  const key = loadKey(dataDir);
  const fail = (status, message) => { throw new RequestError(status, message); };
  const found = (row, message = 'Запись не найдена. Обновите страницу.') => row || fail(404, message);

  // ——— Сайт и подключения ———
  const projectRow = (pid) => found(db.prepare('SELECT * FROM projects WHERE id = ?').get(pid), 'Проект не найден.');
  function ensureSite(pid) {
    const project = projectRow(pid);
    let row = db.prepare('SELECT * FROM seo_sites WHERE project_id = ?').get(pid);
    if (!row) {
      db.prepare("INSERT OR IGNORE INTO seo_sites (project_id, domain, target_type, created_at, updated_at) VALUES (?, ?, '', ?, ?)").run(pid, hostOf(project.link), nowIso(), nowIso());
      row = db.prepare('SELECT * FROM seo_sites WHERE project_id = ?').get(pid);
    }
    return { project, row };
  }
  function site(pid) {
    const { project, row } = ensureSite(pid);
    const timeZone = validTimeZone(project.time_zone) ? project.time_zone : 'Europe/Moscow';
    // Новый сайт — без цели (тестовые публикации), пока её не выберут явно; старые строки мигрированы в seoSchema.
    const target = row.target_type ? { type: row.target_type, settings: parse(row.target_settings, {}) } : { type: '', settings: {} };
    return {
      projectId: pid, domain: row.domain, articlesPath: row.articles_path, cms: target.type ? cmsOf(target.type) : row.cms, target, webRoot: row.web_root, mode: row.mode,
      perWeek: row.per_week, publishDays: parse(row.publish_days, [1, 3, 5]), publishTime: row.publish_time, author: row.author,
      enabled: Boolean(row.enabled), guidelines: row.guidelines || '', palette: parse(row.palette, null), timeZone, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  const targetSecret = (pid) => {
    const blob = db.prepare('SELECT target_secret FROM seo_sites WHERE project_id = ?').get(pid)?.target_secret;
    if (!blob) return '';
    try { return unseal(key, `${pid}/target`, blob); } catch { return ''; }
  };
  function targetView(pid) {
    const { row } = ensureSite(pid);
    const { target } = site(pid);
    return { type: target.type, label: targetLabel(target.type), configured: Boolean(target.type), settings: target.settings, hasSecret: Boolean(row.target_secret),
      checkedAt: row.target_checked_at || null, status: row.target_status || 'unchecked', error: row.target_error || '' };
  }
  const siteView = (value) => ({ ...value, palette: effectivePalette(value.palette), paletteIsDefault: !value.palette?.colors?.length, target: targetView(value.projectId), articlesUrl: value.domain ? `https://${value.domain}${sectionPath(value.articlesPath)}` : '', nextSlots: upcomingSlots(value, value.timeZone, clock(), 3, occupiedSlots(value.projectId)) });

  function siteInput(data, current) {
    const value = { ...current };
    if (data.domain !== undefined) {
      value.domain = hostOf(clip(data.domain, 200)).replace(/:\d+$/, '');
      if (value.domain && !publicHostname(value.domain)) fail(400, 'Укажите домен сайта, например example.ru (IP-адреса и внутренние имена не подходят).');
    }
    if (data.articlesPath !== undefined) {
      const path = sectionPath(clip(data.articlesPath, 120));
      if (!/^\/[a-z0-9_\-/]*$/i.test(path) || path.includes('..')) fail(400, 'Раздел статей — путь латиницей, например /blog/.');
      value.articlesPath = path;
    }
    if (data.cms !== undefined) {
      if (!['static', 'modx', 'wordpress', 'hook'].includes(data.cms)) fail(400, 'Выберите CMS: static, MODX или WordPress.');
      // Подсказка для автоопределения. Цель меняется только у уже настроенного сайта при смене CMS (старое поведение);
      // ненастроенный сайт остаётся без цели, пока её не выберут на шаге «Цель публикации».
      if (current.target.type && data.cms !== 'hook' && data.cms !== current.cms) value.targetChanged = migrateCms(data.cms, parse(connectionRow(current.projectId, 'ssh')?.settings, {}), value.articlesPath);
      value.cms = data.cms;
    }
    if (data.webRoot !== undefined) {
      const root = clip(data.webRoot, 300);
      if (root) { try { value.webRoot = normalizeRoot(root); } catch (error) { fail(400, error.message); } } else value.webRoot = '';
    }
    if (data.mode !== undefined) { if (!['review', 'auto'].includes(data.mode)) fail(400, 'Режим: с утверждением или полностью автоматически.'); value.mode = data.mode; }
    if (data.perWeek !== undefined) { if (!Number.isInteger(data.perWeek) || data.perWeek < 1 || data.perWeek > 14) fail(400, 'Статей в неделю — от 1 до 14.'); value.perWeek = data.perWeek; }
    if (data.publishDays !== undefined) {
      const days = Array.isArray(data.publishDays) ? [...new Set(data.publishDays)].sort() : null;
      if (!days?.length || days.some((item) => !Number.isInteger(item) || item < 1 || item > 7)) fail(400, 'Выберите хотя бы один день публикации.');
      value.publishDays = days;
    }
    if (data.publishTime !== undefined) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(data.publishTime)) fail(400, 'Время публикации в формате ЧЧ:ММ.'); value.publishTime = data.publishTime; }
    if (data.author !== undefined) value.author = clip(data.author, 100);
    // Эхо всего объекта сайта (там палитра — уже «действующая») палитру не меняет: признак — поле paletteIsDefault.
    if (data.palette !== undefined && data.paletteIsDefault === undefined) { value.palette = paletteInput(data.palette, fail); value.paletteChanged = true; }
    if (data.enabled !== undefined) { if (typeof data.enabled !== 'boolean') fail(400, 'Поле «Автопостинг включён» — да или нет.'); value.enabled = data.enabled; }
    if (data.guidelines !== undefined) {
      if (typeof data.guidelines !== 'string' || data.guidelines.length > 3000) fail(400, 'Постоянные требования — до 3000 символов.');
      value.guidelines = data.guidelines.trim();
    }
    return value;
  }

  function connectionRow(pid, kind) { return db.prepare('SELECT * FROM seo_connections WHERE project_id = ? AND kind = ?').get(pid, kind); }
  function connection(pid, kind) {
    const row = connectionRow(pid, kind);
    if (!row) return null;
    let secret = '';
    if (row.secret) { try { secret = unseal(key, `${pid}/${kind}`, row.secret); } catch { secret = ''; } }
    return { settings: parse(row.settings, {}), secret, status: row.status };
  }
  const connectionView = (row, kind) => row ? {
    kind, status: row.status, settings: parse(row.settings, {}), hasSecret: Boolean(row.secret), checkedAt: row.checked_at, error: row.error || '',
    ...(demoForced() && kind !== 'ssh' ? { note: 'Демо-режим: анализ использует демо-данные.' } : {}),
  } : { kind, status: 'off', settings: {}, hasSecret: false, checkedAt: null, error: '' };

  function settingsInput(kind, settings = {}) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) fail(400, 'Некорректные настройки подключения.');
    const value = {};
    for (const name of settingKeys[kind]) {
      if (settings[name] === undefined || settings[name] === null || settings[name] === '') continue;
      value[name] = clip(settings[name], 300);
    }
    if (kind === 'ssh') {
      if (value.port && !/^\d{1,5}$/.test(value.port)) fail(400, 'Порт SSH — число.');
      if (value.authType && !['key', 'password'].includes(value.authType)) fail(400, 'Способ входа: ключ или пароль.');
      value.authType ||= 'key';
      if (value.host && !/^[a-z0-9.:\-[\]]+$/i.test(value.host)) fail(400, 'Хост SSH — домен или IP.');
    }
    if (kind === 'wordstat') {
      if (value.folderId && !/^[a-z0-9]{10,50}$/i.test(value.folderId)) fail(400, 'folderId — ID каталога Yandex Cloud (латиница и цифры, например b1g…).');
      value.keyType = value.keyType === 'iam' ? 'iam' : 'api-key';
      if (value.regions) {
        const ids = value.regions.split(/[\s,]+/).filter(Boolean);
        if (ids.length > 100 || ids.some((id) => !/^\d{1,9}$/.test(id))) fail(400, 'Регионы спроса — ID через запятую, например 225 (Россия).');
        value.regions = ids.join(',');
      }
      if (value.devices && !/^(DEVICE_(ALL|DESKTOP|PHONE|TABLET))(,DEVICE_(ALL|DESKTOP|PHONE|TABLET)){0,2}$/.test(value.devices)) fail(400, 'Устройства: DEVICE_ALL, DEVICE_DESKTOP, DEVICE_PHONE или DEVICE_TABLET.');
    }
    if (kind === 'topvisor') {
      if (value.userId && !/^\d{1,12}$/.test(value.userId)) fail(400, 'User ID Топвизора — число.');
      if (value.projectId && !/^\d{1,12}$/.test(value.projectId)) fail(400, 'ID проекта Топвизора — число.');
      if (value.regionIndexes) {
        const ids = value.regionIndexes.split(/[\s,]+/).filter(Boolean);
        if (ids.length > 20 || ids.some((id) => !/^\d{1,9}$/.test(id))) fail(400, 'Регионы Топвизора — индексы через запятую.');
        value.regionIndexes = ids.join(',');
      }
    }
    return value;
  }

  async function checkConnection(pid, kind) {
    const current = connection(pid, kind);
    if (!current) fail(404, 'Подключение ещё не настроено.');
    let status = 'connected';
    let error = '';
    let note = '';
    if (!current.secret) { status = 'error'; error = 'Не сохранён токен или ключ.'; }
    else if (kind === 'ssh') {
      const { webRoot } = site(pid);
      try {
        const result = await withSsh(current.settings, current.secret, (client) => exec(client, webRoot ? `test -d ${shellQuote(webRoot)} && echo root-ok || echo root-missing` : 'echo ok'));
        if (result.stdout.includes('root-missing')) { status = 'error'; error = 'Подключение есть, но корень сайта не найден на сервере.'; }
        else note = 'SSH-подключение работает.';
      } catch (issue) { status = 'error'; error = issue.message || 'Не удалось подключиться по SSH.'; }
    } else if (demoForced()) {
      status = 'unchecked'; note = 'Демо-режим (SEO_DEMO=1): реальная проверка не выполнялась.';
    } else {
      try { note = await sources[kind].check(current); } catch (issue) { status = 'error'; error = issue.message || 'Проверка не прошла.'; }
    }
    db.prepare('UPDATE seo_connections SET status = ?, error = ?, checked_at = ? WHERE project_id = ? AND kind = ?').run(status, error, nowIso(), pid, kind);
    return { ...connectionView(connectionRow(pid, kind), kind), ...(note ? { note } : {}) };
  }

  // ——— Анализ ———
  const latestAnalysis = (pid) => db.prepare('SELECT * FROM seo_analyses WHERE project_id = ? ORDER BY started_at DESC LIMIT 1').get(pid);
  const readyAnalysis = (pid) => db.prepare("SELECT * FROM seo_analyses WHERE project_id = ? AND status = 'ready' ORDER BY started_at DESC LIMIT 1").get(pid);
  const analysisView = (row) => row ? { id: row.id, status: row.status, source: row.source, summary: parse(row.summary, {}), error: row.error, startedAt: row.started_at, finishedAt: row.finished_at } : null;
  const runningAnalyses = new Set();
  db.prepare("UPDATE seo_analyses SET status = 'failed', error = 'Анализ прервался при перезапуске сервиса.', finished_at = ? WHERE status = 'running'").run(nowIso());

  function startAnalysis(pid) {
    const value = site(pid);
    if (!value.domain) fail(400, 'Сначала укажите домен сайта.');
    if (runningAnalyses.has(pid) || latestAnalysis(pid)?.status === 'running') fail(409, 'Анализ уже идёт. Дождитесь результата.');
    const id = randomUUID();
    db.prepare("INSERT INTO seo_analyses (id, project_id, status, started_at) VALUES (?, ?, 'running', ?)").run(id, pid, nowIso());
    runningAnalyses.add(pid);
    setImmediate(() => runAnalysis(id, pid, value).finally(() => runningAnalyses.delete(pid)));
    return { id, status: 'running' };
  }

  async function runAnalysis(id, pid, value) {
    try {
      const crawled = await (writer.crawl || crawl)(value.domain);
      const [metrika, gsc, webmaster, topvisor] = await Promise.all(['metrika', 'gsc', 'webmaster', 'topvisor'].map((kind) => load(kind, connection(pid, kind), value.domain)));
      const phrases = [...new Set([...(gsc.rows || []).sort((a, b) => b.impressions - a.impressions).map((row) => row.q), ...(webmaster.queries || []).map((row) => row.q)])].slice(0, 15);
      const wordstat = await load('wordstat', connection(pid, 'wordstat'), value.domain, { phrases });
      const result = analyze({ crawl: crawled, metrika, gsc, webmaster, topvisor, wordstat, articlesPath: value.articlesPath });
      // Ссылочный профиль (внешние ссылки из Вебмастера) — в сводку анализа, вкладка «Внешние ссылки».
      result.summary.backlinks = webmaster?.backlinks || null;
      transaction(() => {
        const page = db.prepare('INSERT OR IGNORE INTO seo_pages (analysis_id, url, title, h1, words, depth, inlinks, outlinks, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const item of result.pages) page.run(id, item.url, item.title, item.h1, item.words, item.depth ?? 0, item.inlinks, item.outlinks, item.kind);
        const link = db.prepare('INSERT INTO seo_links (analysis_id, from_url, to_url, anchor) VALUES (?, ?, ?, ?)');
        for (const item of result.links.slice(0, 20000)) link.run(id, item.from, item.to, item.anchor || '');
        const active = db.prepare(`SELECT a.id, a.status, a.publish_mode, c.name FROM seo_articles a JOIN seo_clusters c ON c.id = a.cluster_id
          WHERE a.project_id = ? AND a.status != 'rejected'`).all(pid).map((row) => ({ ...row, name: row.name.toLowerCase() }));
        // Отклонённые темы остаются отклонёнными и после нового анализа (пока их не вернут вручную).
        const rejected = new Set(db.prepare("SELECT c.name FROM seo_clusters c JOIN seo_analyses a ON a.id = c.analysis_id WHERE a.project_id = ? AND a.status = 'ready' AND c.status = 'rejected' AND a.id = (SELECT id FROM seo_analyses WHERE project_id = ? AND status = 'ready' ORDER BY started_at DESC LIMIT 1)").all(pid, pid).map((row) => row.name.toLowerCase()));
        const cluster = db.prepare('INSERT INTO seo_clusters (id, analysis_id, project_id, name, queries, demand, landing_url, position, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const item of result.clusters) {
          const clusterId = randomUUID();
          let status = item.status;
          if (rejected.has(item.name.toLowerCase()) && (status === 'need_article' || status === 'strengthen')) status = 'rejected';
          for (const article of active.filter((entry) => entry.name === item.name.toLowerCase())) {
            db.prepare('UPDATE seo_articles SET cluster_id = ? WHERE id = ?').run(clusterId, article.id);
            const mapped = article.status === 'published' && !['ssh', 'http'].includes(article.publish_mode) ? 'planned' : clusterByArticle[article.status];
            if (status === 'need_article' || status === 'strengthen' || article.status !== 'published') status = mapped || status;
          }
          cluster.run(clusterId, id, pid, item.name, JSON.stringify(item.queries), item.demand, item.landingUrl, item.position, status);
        }
        db.prepare("UPDATE seo_analyses SET status = 'ready', source = ?, summary = ?, finished_at = ? WHERE id = ?").run(result.source, JSON.stringify(result.summary), nowIso(), id);
        // Храним 5 последних анализов; кластеры, на которые ссылаются статьи, переживут удаление через снимок в статье.
        const old = db.prepare("SELECT id FROM seo_analyses WHERE project_id = ? AND status != 'running' ORDER BY started_at DESC LIMIT -1 OFFSET 5").all(pid);
        for (const row of old) db.prepare('DELETE FROM seo_analyses WHERE id = ?').run(row.id);
      });
    } catch (error) {
      log.error?.(`SEO-анализ ${pid}: ${error.message}`);
      db.prepare("UPDATE seo_analyses SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run('Анализ не завершился. Попробуйте ещё раз.', nowIso(), id);
    }
  }

  const clusterView = (row) => row ? { id: row.id, analysisId: row.analysis_id, name: row.name, queries: parse(row.queries, []), demand: row.demand, landingUrl: row.landing_url, position: row.position, status: row.status } : null;
  const pageRows = (analysisId) => db.prepare('SELECT url, title, h1, words, depth, inlinks, outlinks, kind FROM seo_pages WHERE analysis_id = ? ORDER BY depth, inlinks DESC, url LIMIT 500').all(analysisId);

  // ——— Статьи ———
  const articleRow = (id) => db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(id);
  const imageRows = (articleId) => db.prepare('SELECT id, role, type, generator, created_at FROM seo_images WHERE article_id = ? ORDER BY role').all(articleId);
  const publishedDir = (row) => join(dataDir, 'published', row.project_id, row.slug);
  const pushingImages = new Set();
  // Без настоящих картинок (обложка и главный экран — JPEG/PNG, не SVG-заглушка) статья на сайт не уходит.
  function imageProblem(articleId) {
    if (process.env.SEO_ALLOW_NO_IMAGES === '1') return '';
    const images = imageRows(articleId);
    const missing = [['cover', 'обложки'], ['hero', 'картинки главного экрана']].filter(([role]) => !images.some((image) => image.role === role && image.type !== 'image/svg+xml')).map(([, name]) => name);
    if (!missing.length) return '';
    const placeholder = images.some((image) => image.generator === 'placeholder');
    return `Без картинок статья на сайт не уходит: нет ${missing.join(' и ')}${placeholder ? ' (стоит заглушка)' : ''}. Перегенерируйте картинки или загрузите свои.`;
  }
  const noImages = (message) => { const error = new RequestError(409, message); error.code = 'no_images'; return error; };
  // Ожидаемый адрес до публикации — по цели: post — /slug/ (постоянные ссылки «название записи»), CPT — /тип/slug/, остальное — раздел статей.
  const expectedUrl = (value, slug) => {
    if (value.target.type === 'wp-posts') return `${originOf(value.domain)}/${slug}/`;
    if (value.target.type === 'wp-cpt-existing' && value.target.settings.postType) return `${originOf(value.domain)}/${value.target.settings.postType}/${slug}/`;
    return articleUrl(value, slug);
  };
  function articleView(row, full = false) {
    const value = site(row.project_id);
    const cluster = row.cluster_id ? db.prepare('SELECT * FROM seo_clusters WHERE id = ?').get(row.cluster_id) : null;
    const history = parse(row.history, []);
    const dryRunPublished = row.status === 'published' && row.publish_mode === 'dry-run' && row.slug;
    const view = {
      id: row.id, projectId: row.project_id, clusterId: row.cluster_id, clusterName: cluster?.name || history.find((item) => item.clusterName)?.clusterName || '',
      status: row.status, failedPhase: row.status === 'failed' ? row.failed_phase || 'generate' : null,
      title: row.title, slug: row.slug, metaTitle: row.meta_title, metaDescription: row.meta_description, lead: row.lead,
      keywords: parse(row.keywords, []), links: parse(row.links, []), generator: row.generator, revision: row.revision,
      url: row.published_url || (row.slug && value.domain ? expectedUrl(value, row.slug) : ''),
      scheduledAt: row.scheduled_at, timeZone: value.timeZone, publishedAt: row.published_at, publishedUrl: row.published_url, publishMode: row.publish_mode,
      publishNote: row.publish_note || '', imagesStale: Boolean(row.images_stale), imagesPending: Boolean(row.images_pending), imagesPushing: pushingImages.has(row.id),
      imageRegen: row.status === 'generating' && row.regen_return === 'published', imagesProblem: imageProblem(row.id), siteMissing: Boolean(row.site_missing),
      remoteId: row.remote_id || '', targetType: row.target_type || '', siteHttp: row.site_http ?? null,
      siteFound: row.site_http === null || row.site_http === undefined ? null : row.site_http === 200, siteChanged: Boolean(row.site_changed), siteCheckedAt: row.site_checked_at || null, errorCode: row.error_code || '',
      dryRunPath: row.publish_mode === 'dry-run' && row.slug ? `data/published/${row.project_id}/${row.slug}/` : null,
      previewUrl: dryRunPublished ? `/api/seo/articles/${row.id}/published-preview` : `/api/seo/articles/${row.id}/preview`,
      error: row.error, createdAt: row.created_at, updatedAt: row.updated_at,
      images: imageRows(row.id).map((image) => ({ id: image.id, role: image.role, type: image.type, generator: image.generator, url: `/api/seo/images/${image.id}` })),
    };
    if (!full) return view;
    const spec = parse(row.image_spec, {});
    const palette = effectivePalette(spec.palette, value.palette);
    const promptArticle = { title: row.title, lead: row.lead, keywords: parse(row.keywords, []) };
    const imageRefinements = db.prepare("SELECT target, note FROM seo_refinements WHERE article_id = ? AND target IN ('images', 'both') ORDER BY created_at DESC LIMIT 12").all(row.id).reverse();
    return {
      ...view, html: row.html, history, cluster: clusterView(cluster),
      tokens: usage ? usage.article(row.id) : null, balance: balance(),
      palette, paletteOverride: spec.palette || null,
      imageSpec: { add: spec.add || [], remove: spec.remove || [], change: spec.change || [] },
      imagePrompts: Object.fromEntries(['cover', 'hero'].map((role) => [role, imagePrompt(role, promptArticle, imageRefinements, { palette, spec })])),
      refinements: db.prepare('SELECT id, article_id AS articleId, target, note, created_at AS createdAt FROM seo_refinements WHERE article_id = ? ORDER BY created_at DESC LIMIT 20').all(row.id),
    };
  }
  const setClusterStatus = (clusterId, status) => clusterId && db.prepare('UPDATE seo_clusters SET status = ? WHERE id = ?').run(status, clusterId);

  // Месячный лимит картинок кабинета (те же image_limits/image_usage, что у zai-images.mjs).
  const defaultImageLimit = () => aiConfig().images.monthlyLimit;
  // Списание — только после успешной генерации; ошибка Z.AI лимит не тратит.
  function imageQuota(pid) {
    const month = () => wallMinute(clock(), 'Europe/Moscow').slice(0, 7);
    return {
      available() {
        try {
          const limit = db.prepare('SELECT amount FROM image_limits WHERE project_id = ?').get(pid)?.amount ?? defaultImageLimit();
          return (db.prepare('SELECT used FROM image_usage WHERE project_id = ? AND month = ?').get(pid, month())?.used ?? 0) < limit;
        } catch { return false; } // нет таблиц лимита — платные картинки не запускаем
      },
      debit() {
        try { db.prepare('INSERT INTO image_usage VALUES (?, ?, 1) ON CONFLICT(project_id, month) DO UPDATE SET used = used + 1').run(pid, month()); } catch {}
      },
    };
  }

  // Очередь фоновой генерации: не больше двух одновременно, одна статья — одна задача.
  const inFlight = new Set();
  const waiting = [];
  let workers = 0;
  function enqueue(id, target) {
    if (inFlight.has(id)) return;
    inFlight.add(id);
    waiting.push({ id, target });
    pump();
  }
  function pump() {
    while (workers < 2 && waiting.length) {
      const job = waiting.shift();
      workers += 1;
      const projectId = articleRow(job.id)?.project_id;
      usageContext.run({ projectId, articleId: job.id }, () => generate(job.id, job.target)).finally(() => { workers -= 1; inFlight.delete(job.id); pump(); });
    }
  }
  db.prepare("UPDATE seo_articles SET status = 'published', regen_return = NULL, error = 'Перегенерация картинок прервалась при перезапуске — запустите её снова.', updated_at = ? WHERE status = 'generating' AND regen_return = 'published'").run(nowIso());
  db.prepare("UPDATE seo_articles SET status = 'failed', failed_phase = 'generate', error = 'Генерация прервалась при перезапуске. Нажмите «Повторить генерацию».', updated_at = ? WHERE status = 'generating'").run(nowIso());
  // Публикация, прерванная перезапуском, не повторяется вслепую: её результат на сайте неизвестен.
  db.prepare("UPDATE seo_articles SET status = 'failed', failed_phase = 'publish', error = 'Публикация прервалась при перезапуске сервиса. Проверьте сайт и повторите публикацию — повтор не создаст дубль.', updated_at = ? WHERE status = 'publishing'").run(nowIso());

  async function generate(id, target) {
    const row = articleRow(id);
    if (!row || row.status !== 'generating') return;
    try {
      const value = site(row.project_id);
      const project = projectRow(row.project_id);
      const clusterRow = db.prepare('SELECT * FROM seo_clusters WHERE id = ?').get(row.cluster_id);
      const history = parse(row.history, []);
      const cluster = clusterView(clusterRow) || history.find((item) => item.cluster)?.cluster;
      if (!cluster) throw new Error('Кластер статьи больше не существует. Отклоните статью и подберите темы заново.');
      const analysis = readyAnalysis(row.project_id);
      const pages = analysis ? pageRows(analysis.id) : [];
      // Только уточнения этой статьи; постоянные требования проекта идут через site.guidelines.
      const refinements = db.prepare('SELECT target, note FROM seo_refinements WHERE article_id = ? ORDER BY created_at DESC LIMIT 12').all(id).reverse();
      const others = db.prepare("SELECT title, slug FROM seo_articles WHERE project_id = ? AND id != ? AND status != 'rejected' AND title != ''").all(row.project_id, id);
      const existingTitles = [...pages.filter((page) => page.kind === 'article' || page.kind === 'service').map((page) => page.h1 || page.title), ...others.map((item) => item.title)];
      let article = { title: row.title, slug: row.slug, metaTitle: row.meta_title, metaDescription: row.meta_description, lead: row.lead, html: row.html,
        keywords: parse(row.keywords, []), links: parse(row.links, []), generator: row.generator };
      const revision = row.revision + 1;
      const textChanged = target !== 'images' || !row.html;
      if (textChanged) {
        article = await (writer.writeArticle || writeArticle)({ project, site: value, cluster, pages, existingTitles, refinements, revision: row.revision,
          previous: row.html ? { title: row.title, lead: row.lead } : null, existingSlugs: others.map((item) => item.slug).filter(Boolean) });
      }
      const spec = parse(row.image_spec, {});
      const palette = effectivePalette(spec.palette, value.palette);
      const oldImages = imageRows(id);
      const placeholdersOnly = oldImages.every((image) => image.generator === 'placeholder');
      const refreshImages = target !== 'text' || !oldImages.length || placeholdersOnly;
      // Перегенерация одной картинки: только эта роль, вторая остаётся (если её нет — делаем обе).
      const onlyRoles = target === 'images' && Array.isArray(spec.pendingRoles) ? spec.pendingRoles.filter((role) => ['cover', 'hero'].includes(role)) : null;
      const imageRoles = onlyRoles?.length && ['cover', 'hero'].every((role) => onlyRoles.includes(role) || oldImages.some((image) => image.role === role)) ? onlyRoles : ['cover', 'hero'];
      // Для «только текст» с AI-картинками новые платные картинки не заказываем — помечаем, что они могли устареть.
      const images = refreshImages
        ? await (writer.makeImages || makeImages)({ article, site: value, refinements, revision, quota: imageQuota(row.project_id), palette, spec, prompts: spec.pendingPrompts || {}, roles: imageRoles,
          ...(target === 'text' ? { apiKey: '' } : {}) })
        : null;
      const stale = !images && textChanged && article.title !== row.title ? 1 : images ? 0 : row.images_stale;
      transaction(() => {
        const current = articleRow(id);
        if (!current || current.status !== 'generating') return;
        if (current.regen_return === 'published') {
          // Опубликованная статья: меняются только картинки, статья остаётся опубликованной; на сайт — кнопкой «Догрузить картинки».
          const entry = { revision, at: nowIso(), target: 'images', generator: article.generator, title: current.title, clusterName: cluster.name,
            notes: refinements.filter((item) => item.target !== 'text').map((item) => item.note), ...(images?.some((image) => image.note) ? { imageNote: images.find((image) => image.note).note } : {}),
            ...(images ? { imagePrompts: Object.fromEntries(images.map((image) => [image.role, image.prompt])) } : {}) };
          db.prepare("UPDATE seo_articles SET status = 'published', regen_return = NULL, revision = ?, history = ?, images_stale = 0, images_pending = 1, error = ?, updated_at = ? WHERE id = ?")
            .run(revision, JSON.stringify([...history.map(({ cluster: _, ...item }) => item), entry].slice(-20)), images?.find((image) => image.note)?.note || '', nowIso(), id);
          if (images) saveImages(id, images);
          if (images && (spec.pendingPrompts || spec.pendingRoles)) { const { pendingPrompts: _, pendingRoles: __, ...rest } = spec; db.prepare('UPDATE seo_articles SET image_spec = ? WHERE id = ?').run(JSON.stringify(rest), id); }
          return;
        }
        const entry = { revision, at: nowIso(), target, generator: article.generator, title: article.title, clusterName: cluster.name, cluster,
          notes: refinements.filter((item) => target === 'both' || item.target === 'both' || item.target === target).map((item) => item.note),
          ...(images?.some((image) => image.note) ? { imageNote: images.find((image) => image.note).note } : {}),
          ...(images ? { imagePrompts: Object.fromEntries(images.map((image) => [image.role, image.prompt])) } : {}) };
        db.prepare(`UPDATE seo_articles SET status = 'review', failed_phase = NULL, title = ?, slug = ?, meta_title = ?, meta_description = ?, lead = ?, html = ?, keywords = ?, links = ?,
          generator = ?, revision = ?, history = ?, images_stale = ?, error = '', updated_at = ? WHERE id = ?`).run(article.title, article.slug, article.metaTitle, article.metaDescription,
          article.lead, article.html, JSON.stringify(article.keywords), JSON.stringify(article.links), article.generator, revision,
          JSON.stringify([...history.map(({ cluster: _, ...item }) => item), entry].slice(-20)), stale, nowIso(), id);
        if (images) saveImages(id, images);
        // Ручные промпты действуют на одну генерацию; накопленные «добавить/убрать/изменить» остаются.
        if (images && (spec.pendingPrompts || spec.pendingRoles)) { const { pendingPrompts: _, pendingRoles: __, ...rest } = spec; db.prepare('UPDATE seo_articles SET image_spec = ? WHERE id = ?').run(JSON.stringify(rest), id); }
        setClusterStatus(current.cluster_id, 'in_review');
      });
    } catch (error) {
      // Опубликованная статья при сбое картинок остаётся опубликованной (старые картинки на месте).
      db.prepare("UPDATE seo_articles SET status = 'published', regen_return = NULL, error = ?, updated_at = ? WHERE id = ? AND status = 'generating' AND regen_return = 'published'")
        .run(clip(error.message || 'Не удалось перегенерировать картинки.', 400), nowIso(), id);
      // Сбой генерации не делает статью публикуемой: она остаётся в очереди с failedPhase='generate'.
      db.prepare("UPDATE seo_articles SET status = 'failed', failed_phase = 'generate', scheduled_at = NULL, error = ?, updated_at = ? WHERE id = ? AND status = 'generating'")
        .run(clip(error.message || 'Не удалось сгенерировать статью.', 400), nowIso(), id);
    }
  }
  // Заменяются только роли из images (перегенерация одной картинки не трогает вторую).
  function saveImages(id, images) {
    for (const role of new Set(images.map((image) => image.role))) db.prepare('DELETE FROM seo_images WHERE article_id = ? AND role = ?').run(id, role);
    const insert = db.prepare('INSERT INTO seo_images (id, article_id, role, type, bytes, prompt, generator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const image of images) insert.run(randomUUID(), id, image.role, image.type, image.bytes, image.prompt, image.generator, nowIso());
  }

  function plan(pid, count = 3, clusterIds = null) {
    const analysis = readyAnalysis(pid);
    if (!analysis) fail(409, 'Сначала запустите анализ сайта.');
    let candidates;
    if (clusterIds) {
      candidates = clusterIds.map((id) => db.prepare('SELECT * FROM seo_clusters WHERE id = ? AND project_id = ?').get(id, pid)).filter(Boolean);
      if (candidates.length !== clusterIds.length) fail(404, 'Часть кластеров не найдена. Обновите страницу.');
      if (candidates.some((item) => ['in_review', 'planned', 'published'].includes(item.status))) fail(409, 'По части кластеров статья уже готовится или опубликована.');
    } else {
      // Автоподбор: только темы без статьи и для усиления; отклонённые (rejected) не берутся.
      candidates = db.prepare(`SELECT * FROM seo_clusters WHERE analysis_id = ? AND status IN ('need_article', 'strengthen')
        ORDER BY CASE status WHEN 'need_article' THEN 0 ELSE 1 END, demand DESC LIMIT ?`).all(analysis.id, count);
    }
    const ids = transaction(() => candidates.slice(0, count).map((cluster) => {
      const id = randomUUID();
      db.prepare(`INSERT INTO seo_articles (id, project_id, cluster_id, status, title, history, created_at, updated_at) VALUES (?, ?, ?, 'generating', ?, ?, ?, ?)`)
        .run(id, pid, cluster.id, cluster.name, JSON.stringify([{ revision: 0, at: nowIso(), clusterName: cluster.name, cluster: clusterView(cluster) }]), nowIso(), nowIso());
      setClusterStatus(cluster.id, 'in_review');
      return id;
    }));
    for (const id of ids) enqueue(id, 'both');
    return ids.map((id) => articleView(articleRow(id)));
  }

  function regenerate(row, target, note) {
    if (row.status === 'generating') fail(409, 'Статья уже генерируется.');
    const published = row.status === 'published';
    if (published && target !== 'images') fail(409, 'У опубликованной статьи перегенерировать можно только картинки; текст правится вручную.');
    if (published && pushingImages.has(row.id)) fail(409, 'Картинки сейчас отправляются на сайт. Дождитесь окончания.');
    if (!published && !['review', 'failed', 'approved'].includes(row.status)) fail(409, 'Перегенерировать можно статью на утверждении или с ошибкой.');
    transaction(() => {
      if (note) db.prepare('INSERT INTO seo_refinements (id, project_id, article_id, target, note, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(randomUUID(), row.project_id, row.id, target, note, nowIso());
      if (published) db.prepare("UPDATE seo_articles SET status = 'generating', regen_return = 'published', error = '', updated_at = ? WHERE id = ?").run(nowIso(), row.id);
      else db.prepare("UPDATE seo_articles SET status = 'generating', failed_phase = NULL, scheduled_at = NULL, error = '', updated_at = ? WHERE id = ?").run(nowIso(), row.id);
    });
    enqueue(row.id, target);
  }

  function occupiedSlots(pid) {
    return db.prepare("SELECT scheduled_at FROM seo_articles WHERE project_id = ? AND scheduled_at IS NOT NULL AND status IN ('approved', 'publishing', 'published')").all(pid).map((row) => row.scheduled_at);
  }
  // Публиковать можно: review (утверждение), approved (сразу или в слот), failed после сбоя публикации.
  // Сбой генерации (failedPhase='generate') сначала требует повторной генерации и проверки.
  const forced = new Set();
  function approve(row, when, force = false) {
    const publishable = row.status === 'review' || row.status === 'approved' || (row.status === 'failed' && row.failed_phase === 'publish');
    if (row.status === 'failed' && row.failed_phase !== 'publish') fail(409, 'Генерация этой статьи не удалась. Сначала повторите генерацию и проверьте текст.');
    if (!publishable || !row.html) fail(409, 'Утвердить можно только готовую статью на утверждении.');
    if (target(row.project_id, row).mode !== 'dry-run') { const problem = imageProblem(row.id); if (problem) throw noImages(problem); }
    const value = site(row.project_id);
    let slot;
    if (when === 'now') slot = wallMinute(clock(), value.timeZone);
    else if (row.status === 'approved' && row.scheduled_at) slot = row.scheduled_at;
    else slot = nextFreeSlot(value, value.timeZone, occupiedSlots(row.project_id).filter((item) => item !== row.scheduled_at), clock());
    if (!slot) fail(409, 'Нет свободных слотов публикации. Проверьте расписание.');
    db.prepare("UPDATE seo_articles SET status = 'approved', failed_phase = NULL, scheduled_at = ?, error = '', updated_at = ? WHERE id = ?").run(slot, nowIso(), row.id);
    setClusterStatus(row.cluster_id, 'planned');
    if (force) forced.add(row.id); else forced.delete(row.id);
    if (when === 'now') publish(row.id);
  }
  // Опубликованную статью — на сайт заново (та же запись, без дубля).
  function republish(row, force = false) {
    if (!(row.status === 'published' || (row.status === 'failed' && row.failed_phase === 'publish'))) fail(409, 'Отправить заново можно опубликованную статью.');
    if (!row.html) fail(409, 'У статьи нет текста.');
    if (target(row.project_id, row).mode !== 'dry-run') { const problem = imageProblem(row.id); if (problem) throw noImages(problem); }
    const value = site(row.project_id);
    // Статьи нет на сайте (сверка) — публикуем как новую: старая запись удалена, сверять текст не с чем.
    if (row.site_missing) db.prepare("UPDATE seo_articles SET remote_id = '', checksum = '', site_changed = 0 WHERE id = ?").run(row.id);
    db.prepare("UPDATE seo_articles SET status = 'approved', failed_phase = NULL, scheduled_at = ?, error = '', error_code = '', images_pending = 0, updated_at = ? WHERE id = ?").run(wallMinute(clock(), value.timeZone), nowIso(), row.id);
    if (force) forced.add(row.id); else forced.delete(row.id);
    publish(row.id);
  }

  // Демо не уходит на настоящий сайт: статья демо-генератора или анализ с демо-данными → только тестовая публикация.
  function demoBlock(pid, row = null) {
    if (process.env.SEO_ALLOW_DEMO_PUBLISH === '1') return '';
    if (row ? row.generator === 'demo' : generatorName() === 'demo') return 'Статья написана демо-генератором (без ключа Z.AI) — на сайт она не уйдёт, только тестовая публикация.';
    const cluster = row?.cluster_id ? db.prepare('SELECT analysis_id FROM seo_clusters WHERE id = ?').get(row.cluster_id) : null;
    const analysis = (cluster && db.prepare('SELECT * FROM seo_analyses WHERE id = ?').get(cluster.analysis_id)) || readyAnalysis(pid);
    if (!analysis) return '';
    const sourcesState = parse(analysis.summary, {}).sources || {};
    const demo = Object.keys(contentSources).filter((name) => sourcesState[name] === 'demo').map((name) => contentSources[name]);
    return demo.length ? `Анализ построен на демо-данных (${demo.join(', ')}) — публикация на сайт заблокирована, только тестовая. Подключите источники и повторите анализ.` : '';
  }
  function target(pid, row = null) {
    const base = publishTarget(site(pid), connection(pid, 'ssh'), targetSecret(pid));
    if (base.mode === 'dry-run') return base;
    const blocked = demoBlock(pid, row);
    return blocked ? { mode: 'dry-run', host: base.host, reason: blocked, blocked } : base;
  }

  // Статья для адаптера: ID сервиса (amp_id), ревизия, ключи, ссылки и прошлая публикация (remoteId + checksum).
  const articleForSite = (row) => ({ projectId: row.project_id, id: row.id, revision: row.revision, title: row.title, slug: row.slug, metaTitle: row.meta_title,
    metaDescription: row.meta_description, lead: row.lead, html: row.html, keywords: parse(row.keywords, []), links: parse(row.links, []),
    clusterName: (row.cluster_id && db.prepare('SELECT name FROM seo_clusters WHERE id = ?').get(row.cluster_id)?.name) || '',
    remoteId: row.target_type === site(row.project_id).target.type ? row.remote_id : '', checksum: row.target_type === site(row.project_id).target.type ? row.checksum : '' });
  // HTTP-проверка опубликованной страницы с сервера кабинета (netguard, 15 с). Не 200 — «не найдена на сайте» (предупреждение).
  // SEO_URL_CHECK=0 — выключить (тесты, закрытые стенды); в демо-режиме не проверяем.
  async function checkUrl(id, url) {
    if (process.env.SEO_URL_CHECK === '0' || demoForced() || !url) return null;
    let status = 0;
    try { status = (await (writer.urlCheck || safeGet)(url, { timeout: 15_000, limit: 2 * 1024 * 1024 })).status || 0; } catch { status = 0; }
    db.prepare('UPDATE seo_articles SET site_http = ? WHERE id = ?').run(status, id);
    return status;
  }
  // Список опубликованных на сайте статей проекта — для страницы раздела static-dir.
  const staticList = (pid) => site(pid).target.type !== 'static-dir' ? [] : db.prepare("SELECT id, slug, title, lead, published_at FROM seo_articles WHERE project_id = ? AND status = 'published' AND publish_mode = 'ssh' AND target_type = 'static-dir'")
    .all(pid).map((row) => ({ id: row.id, slug: row.slug, title: row.title, lead: row.lead, publishedAt: row.published_at }));
  const publishing = new Set();
  function publish(id) {
    if (publishing.has(id)) return;
    const claimed = db.prepare("UPDATE seo_articles SET status = 'publishing', updated_at = ? WHERE id = ? AND status = 'approved'").run(nowIso(), id).changes;
    if (!claimed) return;
    publishing.add(id);
    setImmediate(async () => {
      try {
        const row = articleRow(id);
        const value = site(row.project_id);
        const destination = target(row.project_id, row);
        const images = db.prepare('SELECT role, type, bytes FROM seo_images WHERE article_id = ?').all(id).map((image) => ({ ...image, bytes: Buffer.from(image.bytes) }));
        const article = articleForSite(row);
        const force = forced.has(id);
        if (destination.mode !== 'dry-run') { const problem = imageProblem(id); if (problem) throw noImages(problem); }
        const result = await publishArticle({ article, site: value, project: projectRow(row.project_id), images, ssh: connection(row.project_id, 'ssh'), secret: targetSecret(row.project_id),
          http: writer.http, dataDir, forceDryRun: destination.mode === 'dry-run', force, list: staticList(row.project_id) });
        forced.delete(id);
        const live = result.mode !== 'dry-run';
        db.prepare(`UPDATE seo_articles SET status = 'published', failed_phase = NULL, published_at = ?, published_url = ?, publish_mode = ?, publish_note = ?, error = '', error_code = '',
          remote_id = ?, checksum = ?, target_type = ?, site_changed = 0, site_checked_at = ?, site_http = NULL, images_pending = CASE WHEN ? THEN 0 ELSE images_pending END, site_missing = CASE WHEN ? THEN 0 ELSE site_missing END, updated_at = ? WHERE id = ?`)
          .run(nowIso(), result.url, result.mode, destination.mode === 'dry-run' ? destination.reason || '' : [result.updated ? 'Запись уже была на сайте — обновлена, дубль не создан.' : '', result.note || ''].filter(Boolean).join(' '),
            live ? result.remoteId || '' : row.remote_id, live ? result.checksum || '' : row.checksum, live ? value.target.type : row.target_type, live ? nowIso() : row.site_checked_at, live ? 1 : 0, live ? 1 : 0, nowIso(), id);
        // Тестовая публикация — статья есть, но на сайте её нет: тема остаётся «planned», не закрывается.
        setClusterStatus(row.cluster_id, live ? 'published' : 'planned');
        if (live) await checkUrl(id, result.url);
      } catch (error) {
        const message = error instanceof SshError || error?.code === 'no_images' ? error.message : `Публикация не удалась: ${clip(error.message, 200) || 'неизвестная ошибка'}.`;
        const changed = error instanceof SiteChangedError;
        db.prepare(`UPDATE seo_articles SET status = 'failed', failed_phase = 'publish', error = ?, error_code = ?, site_changed = CASE WHEN ? THEN 1 ELSE site_changed END,
          site_checked_at = CASE WHEN ? THEN ? ELSE site_checked_at END, updated_at = ? WHERE id = ?`).run(message, changed ? 'site_changed' : ['slug_taken', 'no_images'].includes(error?.code) ? error.code : '', changed ? 1 : 0, changed ? 1 : 0, nowIso(), nowIso(), id);
      } finally { publishing.delete(id); }
    });
  }

  // ——— Планировщик ———
  const queueState = (pid) => ({
    active: db.prepare("SELECT COUNT(*) AS n FROM seo_articles WHERE project_id = ? AND status IN ('generating', 'review', 'approved', 'publishing')").get(pid).n,
    createdToday: db.prepare('SELECT COUNT(*) AS n FROM seo_articles WHERE project_id = ? AND created_at >= ?').get(pid, new Date(clock() - 86_400_000).toISOString()).n,
  });
  const scheduler = createScheduler({
    sites: () => db.prepare("SELECT project_id FROM seo_sites WHERE domain != ''").all().map((row) => site(row.project_id)),
    dueArticles: (pid, nowWall) => db.prepare("SELECT id FROM seo_articles WHERE project_id = ? AND status = 'approved' AND scheduled_at IS NOT NULL AND scheduled_at <= ?").all(pid, nowWall),
    reviewArticles: (pid) => db.prepare("SELECT * FROM seo_articles WHERE project_id = ? AND status = 'review' ORDER BY created_at").all(pid),
    approveSlot: (row) => approve(row, 'slot'),
    publish,
    analysisState: (pid) => analysisView(latestAnalysis(pid)),
    startAnalysis: (pid) => { try { startAnalysis(pid); } catch {} },
    queueState,
    plan: (pid, count) => plan(pid, count),
  }, { clock, log });

  // Что планировщик сделает дальше и почему сейчас ничего не происходит — человеческим языком.
  function schedulerStatus(pid) {
    const value = site(pid);
    const nextSlot = nextFreeSlot(value, value.timeZone, occupiedSlots(pid), clock());
    const waitingImages = db.prepare("SELECT id FROM seo_articles WHERE project_id = ? AND status = 'review'").all(pid).filter((row) => imageProblem(row.id)).length;
    const base = { enabled: value.enabled, mode: value.mode, nextSlot, nextAction: null, reason: null, waitingImages };
    const due = db.prepare("SELECT title, scheduled_at FROM seo_articles WHERE project_id = ? AND status = 'approved' AND scheduled_at IS NOT NULL ORDER BY scheduled_at LIMIT 1").get(pid);
    const destination = target(pid);
    const publishWord = destination.mode !== 'dry-run' ? `на ${destination.host}` : 'тестово (без выкладки на сайт)';
    if (!value.domain) return { ...base, reason: 'Укажите домен сайта в настройках.' };
    if (!value.enabled) {
      return { ...base, nextAction: due ? `Опубликовать «${due.title}» ${publishWord} в ${due.scheduled_at.replace('T', ' ')}` : null,
        reason: 'Автопостинг выключен: новые статьи готовятся только по кнопке «Подобрать темы».' };
    }
    const analysis = latestAnalysis(pid);
    if (!analysis || analysis.status !== 'ready') {
      if (analysis?.status === 'running') return { ...base, reason: 'Идёт анализ сайта.' };
      return value.mode === 'auto' ? { ...base, nextAction: 'Запустить анализ сайта' } : { ...base, reason: 'Нет готового анализа — запустите анализ сайта.' };
    }
    const blockedNote = destination.blocked ? ` ${destination.blocked}` : '';
    if (due) return { ...base, nextAction: `Опубликовать «${due.title}» ${publishWord} в ${due.scheduled_at.replace('T', ' ')}`, reason: blockedNote.trim() || null };
    const { active, createdToday } = queueState(pid);
    const need = Math.min(value.perWeek - active, value.perWeek - createdToday);
    if (need <= 0) {
      const reason = active >= value.perWeek ? `В очереди уже ${active} статей — это недельная норма (${value.perWeek}). Утвердите или отклоните их.` : `Лимит на сутки исчерпан: за последние 24 часа подготовлено ${createdToday} статей.`;
      return { ...base, reason: reason + blockedNote };
    }
    const candidates = db.prepare("SELECT COUNT(*) AS n FROM seo_clusters WHERE analysis_id = ? AND status IN ('need_article', 'strengthen')").get(analysis.id).n;
    if (!candidates) return { ...base, reason: 'Нет новых тем без статьи. Запустите анализ заново или верните отклонённые темы.' };
    const action = `Подготовить ${Math.min(need, candidates)} ${value.mode === 'auto' ? 'статьи и опубликовать их в слоты' : 'статьи на утверждение'} (${generatorName() === 'zai' ? 'Z.AI, платно' : 'демо-генератор'})`;
    return { ...base, nextAction: action, reason: blockedNote.trim() || null };
  }


  // ——— Удаление статьи (в сервисе и на сайте) ———
  async function deleteArticle(row, fromSite) {
    if (['generating', 'publishing'].includes(row.status) || pushingImages.has(row.id)) fail(409, 'Статья сейчас генерируется или публикуется. Дождитесь окончания.');
    const live = row.status === 'published' && ['ssh', 'http'].includes(row.publish_mode) || (row.status === 'failed' && row.failed_phase === 'publish' && row.remote_id);
    let siteResult = null;
    if (live && fromSite) {
      const value = site(row.project_id);
      if (row.target_type && row.target_type !== value.target.type) fail(409, 'Цель публикации сайта сменилась — удалите запись на сайте вручную или снимите галочку «Удалить и с сайта».');
      siteResult = await sshCall(() => removeArticle({ site: value, ssh: connection(row.project_id, 'ssh'), secret: targetSecret(row.project_id), http: writer.http, project: projectRow(row.project_id),
        article: articleForSite(row), list: staticList(row.project_id).filter((item) => item.id !== row.id) }));
    }
    if (row.publish_mode === 'dry-run' && row.slug) { try { rmSync(publishedDir(row), { recursive: true, force: true }); } catch {} }
    transaction(() => {
      db.prepare('DELETE FROM seo_articles WHERE id = ?').run(row.id);
      // Тема снова доступна для статьи, если по ней нет другой живой статьи.
      const other = row.cluster_id && db.prepare("SELECT 1 FROM seo_articles WHERE cluster_id = ? AND status != 'rejected' LIMIT 1").get(row.cluster_id);
      if (row.cluster_id && !other && row.status !== 'rejected') setClusterStatus(row.cluster_id, 'need_article');
    });
    return { ok: true, site: siteResult ? (siteResult.missing ? 'missing' : 'removed') : live ? 'kept' : 'none' };
  }

  // ——— Картинки: своя загрузка и отправка на сайт только картинок ———
  async function readImageBody(req, limit = 10 * 1024 * 1024) {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!['image/jpeg', 'image/png'].includes(type)) fail(415, 'Загрузите картинку JPEG или PNG.');
    const chunks = [];
    let length = 0;
    for await (const chunk of req) { length += chunk.length; if (length > limit) fail(413, 'Картинка больше 10 МБ.'); chunks.push(chunk); }
    const bytes = Buffer.concat(chunks);
    const info = imageInfo(bytes, type);
    if (!info?.supported) fail(400, 'Файл не похож на картинку JPEG или PNG.');
    if (info.width && info.height && (info.width < 600 || info.height < 300)) fail(400, `Картинка слишком маленькая (${info.width}×${info.height}). Нужно хотя бы 600×300.`);
    return { type, bytes };
  }
  function uploadImage(row, role, image) {
    if (!['review', 'approved', 'failed', 'published'].includes(row.status)) fail(409, 'Картинку можно заменить у статьи на утверждении, утверждённой или опубликованной.');
    if (pushingImages.has(row.id)) fail(409, 'Картинки сейчас отправляются на сайт. Дождитесь окончания.');
    transaction(() => {
      db.prepare('DELETE FROM seo_images WHERE article_id = ? AND role = ?').run(row.id, role);
      db.prepare('INSERT INTO seo_images (id, article_id, role, type, bytes, prompt, generator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), row.id, role, image.type, image.bytes, '', 'upload', nowIso());
      const live = row.status === 'published' && ['ssh', 'http'].includes(row.publish_mode);
      const history = parse(row.history, []);
      history.push({ revision: row.revision, at: nowIso(), target: 'upload', role, title: row.title });
      db.prepare("UPDATE seo_articles SET images_stale = 0, images_pending = CASE WHEN ? THEN 1 ELSE images_pending END, history = ?, updated_at = ? WHERE id = ?").run(live ? 1 : 0, JSON.stringify(history.slice(-20)), nowIso(), row.id);
    });
  }
  function startPushImages(row) {
    if (!(row.status === 'published' && ['ssh', 'http'].includes(row.publish_mode) && row.remote_id)) fail(409, 'Догрузить картинки можно у статьи, опубликованной на сайте.');
    if (pushingImages.has(row.id)) fail(409, 'Картинки уже отправляются.');
    const value = site(row.project_id);
    if (row.target_type !== value.target.type) fail(409, 'Цель публикации сайта сменилась — используйте «Обновить на сайте».');
    const problem = imageProblem(row.id);
    if (problem) throw noImages(problem);
    pushingImages.add(row.id);
    setImmediate(async () => {
      try {
        const images = db.prepare('SELECT role, type, bytes FROM seo_images WHERE article_id = ?').all(row.id).map((image) => ({ ...image, bytes: Buffer.from(image.bytes) }));
        const result = await pushImages({ site: value, ssh: connection(row.project_id, 'ssh'), secret: targetSecret(row.project_id), http: writer.http, project: projectRow(row.project_id),
          article: articleForSite(articleRow(row.id)), images, list: staticList(row.project_id) });
        db.prepare("UPDATE seo_articles SET images_pending = 0, error = '', checksum = COALESCE(?, checksum), publish_note = ?, updated_at = ? WHERE id = ?")
          .run(result.checksum || null, 'Картинки обновлены на сайте.', nowIso(), row.id);
        await checkUrl(row.id, row.published_url);
      } catch (error) {
        const message = error instanceof SshError || error?.code === 'no_images' ? error.message : `Картинки не отправлены: ${clip(error.message, 200) || 'неизвестная ошибка'}.`;
        db.prepare('UPDATE seo_articles SET error = ?, site_changed = CASE WHEN ? THEN 1 ELSE site_changed END, updated_at = ? WHERE id = ?').run(message, error instanceof SiteChangedError ? 1 : 0, nowIso(), row.id);
      } finally { pushingImages.delete(row.id); }
    });
  }


  // ——— Сверка с сайтом: какие статьи из «Опубликовано» на самом деле есть на сайте ———
  // Живые публикации проверяются адаптером цели (одно SSH-подключение) и HTTP по адресу; тестовые — «нет на сайте» без проверки.
  const syncing = new Set();
  const syncView = (pid) => ({ ...parse(db.prepare('SELECT sync_state FROM seo_sites WHERE project_id = ?').get(pid)?.sync_state, {}), running: syncing.has(pid) });
  function startSync(pid) {
    if (syncing.has(pid)) fail(409, 'Сверка уже идёт.');
    const value = site(pid);
    const destination = target(pid);
    syncing.add(pid);
    const startedAt = nowIso();
    const save = (state) => db.prepare('UPDATE seo_sites SET sync_state = ? WHERE project_id = ?').run(JSON.stringify(state), pid);
    setImmediate(async () => {
      try {
        const rows = db.prepare("SELECT * FROM seo_articles WHERE project_id = ? AND (status = 'published' OR (status = 'failed' AND failed_phase = 'publish' AND remote_id != ''))").all(pid);
        const live = rows.filter((row) => ['ssh', 'http'].includes(row.publish_mode) && row.target_type === value.target.type);
        const offline = rows.filter((row) => !live.includes(row));
        let states = [];
        let error = '';
        if (live.length) {
          if (destination.mode === 'dry-run') error = 'Цель публикации не настроена или публикация заблокирована — живые статьи не проверены.';
          else {
            try { states = await sshCall(() => siteStates({ site: value, ssh: connection(pid, 'ssh'), secret: targetSecret(pid), http: writer.http, project: projectRow(pid) }, live.map(articleForSite))); }
            catch (failure) { error = failure.message || 'Сайт не ответил.'; }
          }
        }
        const byId = new Map(states.map((state) => [state.id, state]));
        let missing = 0;
        let checked = 0;
        for (const row of live) {
          const state = byId.get(row.id);
          if (!state || state.exists === null) continue;
          checked += 1;
          let gone = !state.exists;
          // Запись есть, но адрес отвечает 404/410 — тоже «нет на сайте» (черновик, корзина, другой адрес).
          if (!gone && row.published_url) { const status = await checkUrl(row.id, row.published_url); if (status === 404 || status === 410) gone = true; }
          if (gone) missing += 1;
          db.prepare('UPDATE seo_articles SET site_missing = ?, site_changed = ?, site_checked_at = ? WHERE id = ?').run(gone ? 1 : 0, state.changed ? 1 : 0, nowIso(), row.id);
        }
        for (const row of offline) db.prepare('UPDATE seo_articles SET site_missing = 1, site_checked_at = ? WHERE id = ?').run(nowIso(), row.id);
        save({ startedAt, finishedAt: nowIso(), total: rows.length, checked, missing: missing + offline.length, offline: offline.length, unchecked: live.length - checked, error });
      } catch (failure) {
        save({ startedAt, finishedAt: nowIso(), error: failure.message || 'Сверка не удалась.' });
      } finally { syncing.delete(pid); }
    });
  }

  // ——— Кластеры, закрытые опубликованными статьями ———
  function coveredClusters(pid) {
    const rows = db.prepare("SELECT * FROM seo_articles WHERE project_id = ? AND status = 'published' ORDER BY published_at DESC").all(pid);
    return rows.map((row) => {
      const cluster = row.cluster_id ? db.prepare('SELECT * FROM seo_clusters WHERE id = ?').get(row.cluster_id) : null;
      const snapshot = parse(row.history, []).find((item) => item.cluster)?.cluster || null;
      const value = clusterView(cluster) || snapshot || {};
      return { clusterId: row.cluster_id, name: value.name || parse(row.history, []).find((item) => item.clusterName)?.clusterName || row.title, queries: (value.queries || []).length,
        demand: value.demand ?? null, position: value.position ?? null, articleId: row.id, title: row.title, url: row.published_url, publishedAt: row.published_at,
        live: ['ssh', 'http'].includes(row.publish_mode), topQueries: (value.queries || []).slice(0, 5).map((item) => (typeof item === 'string' ? item : item.q)).filter(Boolean) };
    });
  }

  // ——— Баланс и тарифы по API: Z.AI (квота подписки или расчётный остаток) и Топвизор (баланс) ———
  const balanceCache = new Map();
  async function balances(pid, refresh = false) {
    const zai = await quota().catch(() => null);
    let topvisor = null;
    const tv = connection(pid, 'topvisor');
    if (tv?.secret && tv.settings.userId) {
      const cached = balanceCache.get(pid);
      if (!refresh && cached && clock() - cached.at < 300_000) topvisor = cached.value;
      else if (demoForced()) topvisor = { error: 'Демо-режим: запросы к Топвизору отключены.' };
      else {
        try { topvisor = await (writer.topvisorBalance || topvisorBalance)(tv); } catch (error) { topvisor = { error: error.message || 'Топвизор не ответил.' }; }
        topvisor.checkedAt = nowIso();
        balanceCache.set(pid, { at: clock(), value: topvisor });
      }
    }
    return { zai, zaiEstimate: balance(), topvisor, topvisorConnected: Boolean(tv?.secret) };
  }

  // ——— Предпросмотр в дизайне сайта: настоящая страница статьи сайта (без скриптов), в ней — текст нашей статьи ———
  const sampleCache = new Map();
  function sampleUrl(row) {
    const own = row.status === 'published' && ['ssh', 'http'].includes(row.publish_mode) && row.published_url;
    if (own) return row.published_url;
    const other = db.prepare("SELECT published_url FROM seo_articles WHERE project_id = ? AND status = 'published' AND publish_mode IN ('ssh', 'http') AND published_url != '' ORDER BY published_at DESC LIMIT 1").get(row.project_id)?.published_url;
    if (other) return other;
    const analysis = readyAnalysis(row.project_id);
    return analysis ? db.prepare("SELECT url FROM seo_pages WHERE analysis_id = ? AND kind = 'article' ORDER BY inlinks DESC LIMIT 1").get(analysis.id)?.url || '' : '';
  }
  async function sitePreview(row, origin) {
    const url = sampleUrl(row);
    if (!url) fail(404, 'Нет образца страницы сайта: опубликуйте первую статью или запустите анализ (нужна хотя бы одна статья на сайте).');
    const value = site(row.project_id);
    const allowed = hostOf(value.domain).replace(/^www\./, '');
    let html = sampleCache.get(url)?.at > clock() - 600_000 ? sampleCache.get(url).html : null;
    if (!html) {
      const page = await (writer.urlGet || safeGet)(url, { timeout: 15_000, limit: 3 * 1024 * 1024, allowHost: (host) => host.replace(/^www\./, '') === allowed }).catch((error) => fail(502, `Страница-образец не открылась: ${error.message}`));
      if (!page.ok || !/html/i.test(page.type || 'text/html')) fail(502, `Страница-образец ответила HTTP ${page.status}.`);
      html = page.text;
      sampleCache.set(url, { at: clock(), html });
    }
    const images = Object.fromEntries(imageRows(row.id).map((image) => [image.role, `${origin}/api/seo/images/${image.id}`]));
    const settings = value.target.settings || {};
    const heroInContent = value.target.type?.startsWith('wp-') ? settings.heroInContent === 'yes' : true;
    let page;
    try {
      page = applyTemplate(html, { article: { id: row.id, title: row.title, metaTitle: row.meta_title, metaDescription: row.meta_description, lead: row.lead, html: row.html },
        url, images: heroInContent && images.hero ? { hero: images.hero } : {} });
    } catch { fail(422, 'В странице-образце не найден блок статьи (<article> или <main>) — посмотрите превью в шаблоне сервиса.'); }
    // Скрипты сайта не выполняются (CSP), ссылки и стили — относительно сайта.
    page = page.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<head([^>]*)>/i, (_, attrs) => `<head${attrs}><base href="${originOf(value.domain)}/">`);
    return { html: page, sample: url };
  }

  // ——— «Идея или ошибка»: отзывы о сервисе ———
  const feedbackView = (row) => ({ id: row.id, projectId: row.project_id, projectName: row.project_id ? db.prepare('SELECT name FROM projects WHERE id = ?').get(row.project_id)?.name || '' : '',
    kind: row.kind, text: row.text, view: row.view, status: row.status, note: row.note, createdAt: row.created_at, updatedAt: row.updated_at });
  const feedbackStatuses = ['new', 'planned', 'done', 'rejected'];

  // ——— Маршруты ———
  const sshConnection = (pid) => {
    const value = connection(pid, 'ssh');
    if (!value?.secret || !value.settings.host) fail(400, 'SSH не настроен: заполните хост, пользователя и ключ или пароль.');
    return value;
  };
  const sshCall = async (action) => {
    try { return await action(); } catch (error) {
      if (error instanceof SshError) fail(error.status, error.message);
      throw error;
    }
  };

  // Необязательное тело: пустое (с любым Content-Type) — это {}.
  async function optionalJson(req) {
    const chunks = [];
    let length = 0;
    for await (const chunk of req) { length += chunk.length; if (length > 10_000) fail(413, 'Данные слишком велики.'); chunks.push(chunk); }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text) return {};
    let data;
    try { data = JSON.parse(text); } catch { fail(400, 'Не удалось прочитать данные формы.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Не удалось прочитать данные формы.');
    return data;
  }

  async function handle(req, res, path, url) {
    const { method } = req;
    let match;
    if (method === 'GET' && path === '/api/seo/wp-plugin/amp-content.zip') {
      const file = new URL('../../integrations/wordpress/amp-content.zip', import.meta.url);
      if (!existsSync(file)) return json(res, { error: 'Архив плагина не собран: выполните npm run build:wp-plugin.' }, 404);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="amp-content.zip"', 'Cache-Control': 'no-store' });
      return res.end(readFileSync(file));
    }
    // Документы для верстальщика/программиста сайта — отрендеренным HTML (без скриптов), приёмник хука — файлом.
    const docs = { '/api/seo/wp-plugin/rules': ['Правила плагина AMP Content', '../../integrations/wordpress/amp-content/RULES.md'], '/api/seo/hook/contract': ['Контракт хука «Амплитуда · Контент»', '../../docs/integration/HOOK_CONTRACT.md'] };
    if (method === 'GET' && docs[path]) {
      const [title, file] = docs[path];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Cache-Control': 'no-store' });
      return res.end(documentPage(title, readFileSync(new URL(file, import.meta.url), 'utf8')));
    }
    if (method === 'GET' && path === '/api/seo/hook/amp-receiver.php') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="amp-receiver.php"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(readFileSync(new URL('../../integrations/hook/amp-receiver.php', import.meta.url)));
    }
    if (path === '/api/seo/feedback') {
      if (method === 'GET') return json(res, db.prepare('SELECT * FROM seo_feedback ORDER BY created_at DESC LIMIT 500').all().map(feedbackView));
      if (method === 'POST') {
        const data = await readJson(req);
        const kind = ['idea', 'bug'].includes(data.kind) ? data.kind : fail(400, 'Выберите: идея или ошибка.');
        const text = typeof data.text === 'string' && data.text.trim() ? clip(data.text.trim(), 4000) : fail(400, 'Опишите идею или ошибку.');
        const projectId = typeof data.projectId === 'string' && db.prepare('SELECT 1 FROM projects WHERE id = ?').get(data.projectId) ? data.projectId : null;
        const id = randomUUID();
        db.prepare('INSERT INTO seo_feedback (id, project_id, kind, text, view, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, projectId, kind, text, clip(data.view || '', 60), nowIso(), nowIso());
        return json(res, feedbackView(db.prepare('SELECT * FROM seo_feedback WHERE id = ?').get(id)), 201);
      }
      fail(405, 'Метод не поддерживается.');
    }
    if ((match = /^\/api\/seo\/feedback\/([\w-]{1,64})$/.exec(path))) {
      const row = found(db.prepare('SELECT * FROM seo_feedback WHERE id = ?').get(match[1]), 'Запись не найдена. Обновите страницу.');
      if (method === 'PUT') {
        const data = await readJson(req);
        const status = data.status === undefined ? row.status : feedbackStatuses.includes(data.status) ? data.status : fail(400, 'Статус: new, planned, done или rejected.');
        const note = data.note === undefined ? row.note : clip(String(data.note ?? ''), 1000);
        db.prepare('UPDATE seo_feedback SET status = ?, note = ?, updated_at = ? WHERE id = ?').run(status, note, nowIso(), row.id);
        return json(res, feedbackView(db.prepare('SELECT * FROM seo_feedback WHERE id = ?').get(row.id)));
      }
      if (method === 'DELETE') { db.prepare('DELETE FROM seo_feedback WHERE id = ?').run(row.id); return json(res, { ok: true }); }
      fail(405, 'Метод не поддерживается.');
    }
    if ((match = /^\/api\/seo\/articles\/([\w-]{1,64})\/images\/(cover|hero)$/.exec(path)) && method === 'POST') {
      const row = found(articleRow(match[1]), 'Статья не найдена. Обновите страницу.');
      uploadImage(row, match[2], await readImageBody(req));
      return json(res, articleView(articleRow(row.id), true));
    }
    if ((match =/^\/api\/seo\/projects\/([\w-]{1,64})(\/.*)?$/.exec(path))) {
      const pid = match[1];
      const rest = match[2] || '';
      projectRow(pid);
      if (method === 'GET' && rest === '') {
        const counts = Object.fromEntries(articleStatuses.map((status) => [status, 0]));
        for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM seo_articles WHERE project_id = ? GROUP BY status').all(pid)) counts[row.status] = row.n;
        return json(res, {
          site: siteView(site(pid)),
          connections: kinds.map((kind) => connectionView(connectionRow(pid, kind), kind)),
          analysis: analysisView(latestAnalysis(pid)),
          counts: { review: counts.review, approved: counts.approved + counts.publishing, published: counts.published, generating: counts.generating, failed: counts.failed,
            failedGenerate: db.prepare("SELECT COUNT(*) AS n FROM seo_articles WHERE project_id = ? AND status = 'failed' AND COALESCE(failed_phase, 'generate') = 'generate'").get(pid).n,
            failedPublish: db.prepare("SELECT COUNT(*) AS n FROM seo_articles WHERE project_id = ? AND status = 'failed' AND failed_phase = 'publish'").get(pid).n },
          scheduler: schedulerStatus(pid),
          generator: generatorName(), demo: demoForced(),
        });
      }
      if (method === 'PUT' && rest === '/site') {
        const data = await readJson(req);
        const value = siteInput(data, site(pid));
        db.prepare(`UPDATE seo_sites SET domain = ?, articles_path = ?, cms = ?, web_root = ?, mode = ?, per_week = ?, publish_days = ?, publish_time = ?, author = ?,
          enabled = ?, guidelines = ?, updated_at = ? WHERE project_id = ?`).run(value.domain, value.articlesPath, value.cms, value.webRoot, value.mode, value.perWeek,
          JSON.stringify(value.publishDays), value.publishTime, value.author, value.enabled ? 1 : 0, value.guidelines, nowIso(), pid);
        if (value.paletteChanged) db.prepare('UPDATE seo_sites SET palette = ? WHERE project_id = ?').run(value.palette ? JSON.stringify(value.palette) : '', pid);
        if (value.targetChanged) {
          db.prepare("UPDATE seo_sites SET target_type = ?, target_settings = ?, target_status = 'unchecked', target_error = '' WHERE project_id = ?").run(value.targetChanged.type, JSON.stringify(value.targetChanged.settings), pid);
        }
        return json(res, siteView(site(pid)));
      }
      if (method === 'PUT' && rest === '/target') {
        const data = await readJson(req);
        const value = targetInput(data.type ?? '', data.settings ?? {}, fail);
        if (data.secret !== undefined && data.secret !== null && typeof data.secret !== 'string') fail(400, 'Секрет должен быть строкой.');
        const secret = typeof data.secret === 'string' ? data.secret.trim() : '';
        if (secret && (secret.length < 16 || secret.length > 500)) fail(400, 'Токен — от 16 до 500 символов.');
        const { row } = ensureSite(pid);
        const sealed = data.secret === null ? null : secret ? seal(key, `${pid}/target`, secret) : row.target_secret ?? null;
        if (needsSecret(value) && !sealed) fail(400, 'Для этого способа нужен токен (секрет) для подписи запросов.');
        db.prepare("UPDATE seo_sites SET target_type = ?, target_settings = ?, target_secret = ?, target_status = 'unchecked', target_error = '', target_checked_at = NULL, updated_at = ? WHERE project_id = ?")
          .run(value.type, JSON.stringify(value.settings), sealed, nowIso(), pid);
        // static-dir: каталог раздела — и путь статей на сайте.
        if (value.type === 'static-dir') db.prepare('UPDATE seo_sites SET articles_path = ? WHERE project_id = ?').run(value.settings.dir, pid);
        if (value.type === 'wp-plugin' && value.settings.sectionSlug) db.prepare('UPDATE seo_sites SET articles_path = ? WHERE project_id = ?').run(`/${value.settings.sectionSlug}/`, pid);
        return json(res, targetView(pid));
      }
      if (method === 'POST' && rest === '/target/check') {
        const value = site(pid);
        let status = 'connected';
        let error = '';
        let note = '';
        let warning = '';
        if (!value.target.type) { status = 'error'; error = 'Цель публикации не настроена.'; }
        else {
          try { ({ note = '', warning = '' } = await pingTarget({ site: value, ssh: connection(pid, 'ssh'), secret: targetSecret(pid), http: writer.http })); } catch (issue) { status = 'error'; error = issue.message || 'Проверка не прошла.'; }
        }
        if (warning) status = 'warning';
        db.prepare('UPDATE seo_sites SET target_status = ?, target_error = ?, target_checked_at = ? WHERE project_id = ?').run(status, warning || error, nowIso(), pid);
        return json(res, { ...targetView(pid), ...(note ? { note } : {}), ...(warning ? { warning } : {}) });
      }
      if (method === 'POST' && rest === '/detect-target') {
        const value = sshConnection(pid);
        return json(res, await sshCall(() => detectTarget({ site: site(pid), ssh: value, crawlPages: (() => { const analysis = readyAnalysis(pid); return analysis ? pageRows(analysis.id) : []; })() })));
      }
      // Топвизор: список проектов и регионов для выбора (только get/projects_2/projects). Ключ — из тела или сохранённый.
      if (method === 'POST' && rest === '/connections/topvisor/projects') {
        const data = await optionalJson(req);
        const saved = connection(pid, 'topvisor');
        const userId = String(data.userId ?? saved?.settings.userId ?? '').trim();
        const secret = typeof data.secret === 'string' && data.secret.trim() ? data.secret.trim() : saved?.secret || '';
        if (!secret) fail(400, 'Введите API-ключ Топвизора.');
        if (demoForced()) return json(res, { projects: [], note: 'Демо-режим (SEO_DEMO=1): запросы к Топвизору отключены.' });
        try { return json(res, { projects: await (writer.topvisorProjects || topvisorProjects)({ settings: { userId }, secret }) }); } catch (error) { fail(400, error.message || 'Топвизор не ответил.'); }
      }
      if ((match = /^\/connections\/(\w+)(\/check)?$/.exec(rest))) {
        const kind = match[1];
        if (!kinds.includes(kind)) fail(404, 'Неизвестный тип подключения.');
        if (match[2]) { if (method !== 'POST') fail(405, 'Метод не поддерживается.'); return json(res, await checkConnection(pid, kind)); }
        if (method === 'PUT') {
          const data = await readJson(req);
          const settings = settingsInput(kind, data.settings);
          if (data.secret !== undefined && data.secret !== null && typeof data.secret !== 'string') fail(400, 'Секрет должен быть строкой.');
          const secret = data.secret?.trim() ? data.secret.trim() : null;
          if (secret && secret.length > 20000) fail(400, 'Ключ слишком длинный.');
          const sealed = secret ? seal(key, `${pid}/${kind}`, secret) : connectionRow(pid, kind)?.secret ?? null;
          db.prepare(`INSERT INTO seo_connections (project_id, kind, settings, secret, status, error, checked_at) VALUES (?, ?, ?, ?, 'unchecked', '', NULL)
            ON CONFLICT (project_id, kind) DO UPDATE SET settings = excluded.settings, secret = excluded.secret, status = 'unchecked', error = '', checked_at = NULL`)
            .run(pid, kind, JSON.stringify(settings), sealed);
          return json(res, connectionView(connectionRow(pid, kind), kind));
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM seo_connections WHERE project_id = ? AND kind = ?').run(pid, kind);
          return json(res, { ok: true });
        }
      }
      if (rest === '/analysis') {
        if (method === 'POST') return json(res, startAnalysis(pid), 202);
        if (method === 'GET') return json(res, analysisView(latestAnalysis(pid)));
      }
      if (method === 'GET' && rest === '/clusters') {
        const analysis = readyAnalysis(pid);
        if (!analysis) return json(res, []);
        const status = url.searchParams.get('status');
        if (status && !status.split(',').every((item) => clusterStatuses.includes(item))) fail(400, 'Неизвестный статус кластера.');
        const rows = db.prepare('SELECT * FROM seo_clusters WHERE analysis_id = ? ORDER BY demand DESC').all(analysis.id);
        return json(res, rows.filter((row) => !status || status.split(',').includes(row.status)).map(clusterView));
      }
      if ((match = /^\/clusters\/([\w-]{1,64})\/restore$/.exec(rest)) && method === 'POST') {
        const cluster = found(db.prepare('SELECT * FROM seo_clusters WHERE id = ? AND project_id = ?').get(match[1], pid), 'Кластер не найден. Обновите страницу.');
        if (cluster.status !== 'rejected') fail(409, 'Кластер не отклонён.');
        const status = !cluster.landing_url ? 'need_article' : cluster.position !== null && cluster.position <= 10 ? 'covered' : 'strengthen';
        setClusterStatus(cluster.id, status);
        return json(res, clusterView(db.prepare('SELECT * FROM seo_clusters WHERE id = ?').get(cluster.id)));
      }
      if (method === 'GET' && rest === '/covered') return json(res, coveredClusters(pid));
      if (rest === '/sync') {
        if (method === 'POST') { startSync(pid); return json(res, syncView(pid), 202); }
        if (method === 'GET') return json(res, syncView(pid));
      }
      if (method === 'GET' && rest === '/balances') return json(res, await balances(pid, url.searchParams.get('refresh') === '1'));
      if (method === 'GET' && rest === '/publish-target') {
        const articleId = url.searchParams.get('articleId');
        const row = articleId ? found(db.prepare('SELECT * FROM seo_articles WHERE id = ? AND project_id = ?').get(articleId, pid), 'Статья не найдена.') : null;
        return json(res, target(pid, row));
      }
      if (method === 'GET' && rest === '/pages') {
        const analysis = readyAnalysis(pid);
        return json(res, analysis ? pageRows(analysis.id) : []);
      }
      if (method === 'GET' && rest === '/links') {
        const analysis = readyAnalysis(pid);
        if (!analysis) return json(res, []);
        const target = url.searchParams.get('url');
        const rows = target
          ? db.prepare('SELECT from_url AS fromUrl, to_url AS toUrl, anchor FROM seo_links WHERE analysis_id = ? AND (to_url = ? OR from_url = ?) LIMIT 1000').all(analysis.id, target, target)
          : db.prepare('SELECT from_url AS fromUrl, to_url AS toUrl, anchor FROM seo_links WHERE analysis_id = ? LIMIT 1000').all(analysis.id);
        return json(res, rows);
      }
      if (method === 'POST' && rest === '/plan') {
        const data = await readJson(req);
        const count = data.count ?? 3;
        if (!Number.isInteger(count) || count < 1 || count > 10) fail(400, 'Количество статей — от 1 до 10.');
        if (data.clusterIds !== undefined && (!Array.isArray(data.clusterIds) || !data.clusterIds.length || data.clusterIds.length > 10 || data.clusterIds.some((id) => typeof id !== 'string'))) {
          fail(400, 'Выберите от 1 до 10 кластеров.');
        }
        const articles = plan(pid, data.clusterIds ? data.clusterIds.length : count, data.clusterIds || null);
        if (!articles.length) fail(409, 'Нет кластеров без статьи. Запустите анализ заново или выберите кластеры вручную.');
        return json(res, articles, 202);
      }
      if (method === 'GET' && rest === '/articles') {
        const status = url.searchParams.get('status');
        if (status && !status.split(',').every((item) => articleStatuses.includes(item))) fail(400, 'Неизвестный статус статьи.');
        const rows = db.prepare('SELECT * FROM seo_articles WHERE project_id = ? ORDER BY COALESCE(published_at, scheduled_at, created_at) DESC, created_at DESC LIMIT 500').all(pid);
        return json(res, rows.filter((row) => !status || status.split(',').includes(row.status)).map((row) => articleView(row)));
      }
      if (method === 'POST' && rest === '/refine') {
        const data = await readJson(req);
        const target = targets.includes(data.target) ? data.target : fail(400, 'Что уточнить: текст, картинки или оба.');
        const note = clip(data.note, 2000) || fail(400, 'Опишите уточнение.');
        if (data.remember !== undefined && typeof data.remember !== 'boolean') fail(400, 'Поле remember — да или нет.');
        // Только статьи, которые в очереди сейчас (на утверждении и со сбоем генерации); будущие — лишь через remember.
        const rows = db.prepare("SELECT * FROM seo_articles WHERE project_id = ? AND (status = 'review' OR (status = 'failed' AND COALESCE(failed_phase, 'generate') = 'generate'))").all(pid);
        transaction(() => {
          const insert = db.prepare('INSERT INTO seo_refinements (id, project_id, article_id, target, note, created_at) VALUES (?, ?, ?, ?, ?, ?)');
          for (const row of rows) {
            insert.run(randomUUID(), pid, row.id, target, note, nowIso());
            db.prepare("UPDATE seo_articles SET status = 'generating', failed_phase = NULL, error = '', updated_at = ? WHERE id = ?").run(nowIso(), row.id);
          }
          if (data.remember) {
            const current = site(pid).guidelines;
            const guidelines = [current, note].filter(Boolean).join('\n').slice(-3000);
            db.prepare('UPDATE seo_sites SET guidelines = ?, updated_at = ? WHERE project_id = ?').run(guidelines, nowIso(), pid);
          }
        });
        for (const row of rows) enqueue(row.id, target);
        return json(res, { count: rows.length });
      }
      if (method === 'POST' && rest === '/ssh/exec') {
        const data = await readJson(req);
        const command = clip(data.command, 4000);
        if (!command) fail(400, 'Введите команду.');
        const value = sshConnection(pid);
        const { webRoot } = site(pid);
        return json(res, await sshCall(() => withSsh(value.settings, value.secret, (client) => exec(client, cdRoot(webRoot, command)))));
      }
      if (rest === '/ssh/files' && (method === 'GET' || method === 'PUT')) {
        const value = sshConnection(pid);
        const { webRoot } = site(pid);
        if (!webRoot) fail(400, 'Укажите корень сайта в настройках.');
        if (method === 'GET') return json(res, await sshCall(() => withSsh(value.settings, value.secret, (client) => listOrRead(client, webRoot, url.searchParams.get('path') || webRoot))));
        const data = await readJson(req);
        if (typeof data.path !== 'string' || typeof data.content !== 'string') fail(400, 'Укажите путь и содержимое файла.');
        return json(res, await sshCall(() => withSsh(value.settings, value.secret, (client) => writeWithBackup(client, webRoot, data.path, data.content))));
      }
      fail(404, 'Страница не найдена.');
    }
    if ((match = /^\/api\/seo\/articles\/([\w-]{1,64})(\/[a-z-]+)?$/.exec(path))) {
      let row = found(articleRow(match[1]), 'Статья не найдена. Обновите страницу.');
      const action = match[2] || '';
      if (method === 'GET' && action === '') return json(res, articleView(row, true));
      if (method === 'GET' && action === '/preview') {
        const images = Object.fromEntries(imageRows(row.id).map((image) => [image.role, `/api/seo/images/${image.id}`]));
        const html = renderPage({ article: { title: row.title, slug: row.slug || 'statya', metaTitle: row.meta_title, metaDescription: row.meta_description, lead: row.lead, html: row.html },
          site: site(row.project_id), project: projectRow(row.project_id), images, publishedAt: row.published_at || nowIso() });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox" });
        return res.end(html);
      }
      if (method === 'GET' && action === '/published-preview') {
        // Локальный просмотр тестовой публикации: тот самый index.html из data/published, картинки — из кабинета.
        if (row.status !== 'published' || row.publish_mode !== 'dry-run' || !row.slug) fail(404, 'Тестовой публикации у этой статьи нет.');
        const file = join(publishedDir(row), 'index.html');
        if (!existsSync(file)) fail(404, 'Файл тестовой публикации не найден.');
        let html = readFileSync(file, 'utf8');
        for (const image of imageRows(row.id)) html = html.replaceAll(`src="${imageName(image)}"`, `src="/api/seo/images/${image.id}"`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox" });
        return res.end(html);
      }
      if (method === 'PUT' && action === '') {
        if (!['review', 'approved', 'failed', 'published'].includes(row.status)) fail(409, 'Править можно статью на утверждении, утверждённую или опубликованную.');
        const data = await readJson(req);
        const title = data.title !== undefined ? clip(data.title, 160) || fail(400, 'Заголовок не может быть пустым.') : row.title;
        const metaTitle = data.metaTitle !== undefined ? clip(data.metaTitle, 70) : row.meta_title;
        const metaDescription = data.metaDescription !== undefined ? clip(data.metaDescription, 170) : row.meta_description;
        const lead = data.lead !== undefined ? clip(data.lead, 600) : row.lead;
        const value = site(row.project_id);
        if (data.palette !== undefined) {
          const spec = parse(row.image_spec, {});
          const override = paletteInput(data.palette, fail);
          if (override) spec.palette = override; else delete spec.palette;
          db.prepare('UPDATE seo_articles SET image_spec = ? WHERE id = ?').run(JSON.stringify(spec), row.id);
        }
        const html = data.html !== undefined ? (typeof data.html === 'string' ? keepSiteLinks(sanitizeHtml(data.html), value.domain) : fail(400, 'Текст статьи должен быть строкой.')) : row.html;
        let scheduledAt = row.scheduled_at;
        if (data.scheduledAt !== undefined) {
          if (data.scheduledAt !== null && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(data.scheduledAt)) fail(400, 'Дата публикации в формате ГГГГ-ММ-ДДTЧЧ:ММ.');
          if (row.status !== 'approved' && data.scheduledAt !== null) fail(409, 'Дату публикации можно задать утверждённой статье.');
          scheduledAt = data.scheduledAt;
        }
        const history = parse(row.history, []);
        history.push({ revision: row.revision, at: nowIso(), target: 'manual', title });
        // Новый заголовок: SVG-обложки перерисовываются сразу (бесплатно), AI-картинки помечаются как устаревшие.
        const images = imageRows(row.id);
        const titleChanged = title !== row.title && images.length > 0;
        const redraw = titleChanged && images.every((image) => image.generator === 'placeholder');
        const svg = redraw ? await makeImages({ article: { title }, site: value, revision: row.revision, apiKey: '', palette: effectivePalette(parse(row.image_spec, {}).palette, value.palette) }) : null;
        transaction(() => {
          db.prepare('UPDATE seo_articles SET title = ?, meta_title = ?, meta_description = ?, lead = ?, html = ?, scheduled_at = ?, history = ?, images_stale = ?, updated_at = ? WHERE id = ?')
            .run(title, metaTitle, metaDescription, lead, html, scheduledAt, JSON.stringify(history.slice(-20)), titleChanged && !redraw ? 1 : row.images_stale, nowIso(), row.id);
          if (svg) saveImages(row.id, svg);
        });
        return json(res, articleView(articleRow(row.id), true));
      }
      if (method === 'POST' && action === '/regenerate') {
        const data = await readJson(req);
        const target = data.target === undefined ? 'both' : targets.includes(data.target) ? data.target : fail(400, 'Что перегенерировать: текст, картинки или оба.');
        // Одна картинка: roles = ['cover'] или ['hero'] — вторая остаётся как есть.
        let roles = null;
        if (data.roles !== undefined) {
          if (!Array.isArray(data.roles) || !data.roles.length || data.roles.some((role) => !['cover', 'hero'].includes(role))) fail(400, 'Какие картинки: cover и/или hero.');
          if (target === 'text') fail(400, 'Выбор картинок — при перегенерации картинок.');
          roles = [...new Set(data.roles)];
        }
        // Картинки: «Добавить / Убрать / Изменить» копятся в image_spec; ручные промпты (cover/hero) — на эту генерацию; палитра статьи.
        if (data.imageEdits !== undefined || data.prompts !== undefined || data.palette !== undefined) {
          if (target === 'text') fail(400, 'Пожелания к картинкам — при перегенерации картинок.');
          let spec = parse(row.image_spec, {});
          if (data.imageEdits !== undefined) {
            if (!data.imageEdits || typeof data.imageEdits !== 'object' || Array.isArray(data.imageEdits)) fail(400, 'Пожелания к картинкам: add, remove, change.');
            spec = mergeImageSpec(spec, data.imageEdits);
          }
          if (data.prompts !== undefined) {
            if (!data.prompts || typeof data.prompts !== 'object') fail(400, 'Промпты: cover и hero.');
            const pending = {};
            for (const role of ['cover', 'hero']) {
              if (data.prompts[role] === undefined || data.prompts[role] === null || data.prompts[role] === '') continue;
              if (typeof data.prompts[role] !== 'string' || data.prompts[role].length > 4000) fail(400, 'Промпт картинки — текст до 4000 символов.');
              pending[role] = data.prompts[role].trim();
            }
            if (Object.keys(pending).length) spec.pendingPrompts = pending; else delete spec.pendingPrompts;
          }
          if (data.palette !== undefined) { const override = paletteInput(data.palette, fail); if (override) spec.palette = override; else delete spec.palette; }
          if (!['review', 'failed', 'approved', 'published'].includes(row.status)) fail(409, 'Перегенерировать можно статью на утверждении, с ошибкой или опубликованную.');
          db.prepare('UPDATE seo_articles SET image_spec = ? WHERE id = ?').run(JSON.stringify(spec), row.id);
        }
        {
          const spec = parse(articleRow(row.id).image_spec, {});
          if (roles && roles.length < 2) spec.pendingRoles = roles; else delete spec.pendingRoles;
          db.prepare('UPDATE seo_articles SET image_spec = ? WHERE id = ?').run(JSON.stringify(spec), row.id);
        }
        regenerate(row, target, clip(data.note, 2000));
        return json(res, articleView(articleRow(row.id), true), 202);
      }
      if (method === 'POST' && action === '/approve') {
        const data = await readJson(req);
        const when = data.when === undefined ? 'slot' : ['slot', 'now'].includes(data.when) ? data.when : fail(400, 'Когда публиковать: slot или now.');
        if (data.force !== undefined && typeof data.force !== 'boolean') fail(400, 'Поле force — да или нет.');
        // «Опубликовать с другим адресом»: адрес занят чужой записью на сайте — добавляем суффикс -2, -3…
        if (data.newSlug !== undefined) {
          if (data.newSlug !== true) fail(400, 'Поле newSlug — true.');
          const base = row.slug.replace(/-\d{1,3}$/, '');
          const taken = new Set(db.prepare('SELECT slug FROM seo_articles WHERE project_id = ? AND id != ?').all(row.project_id, row.id).map((item) => item.slug));
          let next = Number(/-(\d{1,3})$/.exec(row.slug)?.[1] || 1) + 1;
          while (taken.has(`${base}-${next}`)) next += 1;
          db.prepare("UPDATE seo_articles SET slug = ?, error_code = '', remote_id = '', checksum = '' WHERE id = ?").run(`${base}-${next}`, row.id);
          row = articleRow(row.id);
        }
        approve(row, when, data.force === true);
        return json(res, articleView(articleRow(row.id), true));
      }
      if (method === 'POST' && action === '/republish') {
        const data = await optionalJson(req);
        if (data.force !== undefined && typeof data.force !== 'boolean') fail(400, 'Поле force — да или нет.');
        republish(row, data.force === true);
        return json(res, articleView(articleRow(row.id), true), 202);
      }
      if (method === 'POST' && action === '/check-site') {
        if (!['ssh', 'http'].includes(row.publish_mode) || !row.remote_id) fail(409, 'Статья ещё не опубликована на сайте.');
        const value = site(row.project_id);
        if (row.target_type !== value.target.type) fail(409, 'Цель публикации сайта сменилась — сверка со старой записью невозможна.');
        const state = await sshCall(() => siteState({ site: value, ssh: connection(row.project_id, 'ssh'), secret: targetSecret(row.project_id), http: writer.http, article: articleForSite(row) }));
        db.prepare('UPDATE seo_articles SET site_changed = ?, site_missing = ?, site_checked_at = ? WHERE id = ?').run(state.changed ? 1 : 0, state.exists ? 0 : 1, nowIso(), row.id);
        await checkUrl(row.id, row.published_url);
        return json(res, { ...articleView(articleRow(row.id), true), siteExists: state.exists });
      }
      if (method === 'DELETE' && action === '') {
        const data = await optionalJson(req);
        if (data.fromSite !== undefined && typeof data.fromSite !== 'boolean') fail(400, 'Поле fromSite — да или нет.');
        return json(res, await deleteArticle(row, data.fromSite !== false));
      }
      if (method === 'POST' && action === '/push-images') {
        startPushImages(row);
        return json(res, articleView(articleRow(row.id), true), 202);
      }
      if (method === 'GET' && action === '/site-preview') {
        const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.socket?.encrypted ? 'https' : 'http');
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
        const origin = /^[\w.:-]+$/.test(host) ? `${proto === 'https' ? 'https' : 'http'}://${host}` : '';
        const { html, sample } = await sitePreview(row, origin);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-AMP-Sample': encodeURI(sample), 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; img-src * data:; style-src * 'unsafe-inline'; font-src * data:; frame-ancestors 'self'; sandbox allow-same-origin" });
        return res.end(html);
      }
      if (method === 'POST' && action === '/reject') {
        if (['published', 'publishing', 'generating'].includes(row.status)) fail(409, 'Эту статью уже нельзя отклонить.');
        const data = await optionalJson(req);
        if (data.returnCluster !== undefined && typeof data.returnCluster !== 'boolean') fail(400, 'Поле returnCluster — да или нет.');
        db.prepare("UPDATE seo_articles SET status = 'rejected', failed_phase = NULL, scheduled_at = NULL, updated_at = ? WHERE id = ?").run(nowIso(), row.id);
        // По умолчанию тема больше не предлагается (rejected); returnCluster:true — вернуть в работу.
        setClusterStatus(row.cluster_id, data.returnCluster ? 'need_article' : 'rejected');
        return json(res, articleView(articleRow(row.id), true));
      }
      fail(404, 'Страница не найдена.');
    }
    if ((match = /^\/api\/seo\/images\/([\w-]{1,64})$/.exec(path)) && ['GET', 'HEAD'].includes(method)) {
      const image = found(db.prepare('SELECT type, bytes FROM seo_images WHERE id = ?').get(match[1]), 'Изображение не найдено.');
      const headers = { 'Content-Type': image.type, 'Content-Length': image.bytes.length, 'Cache-Control': 'private, max-age=86400' };
      if (image.type === 'image/svg+xml') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
      res.writeHead(200, headers);
      return res.end(method === 'HEAD' ? undefined : Buffer.from(image.bytes));
    }
    fail(404, 'Страница не найдена.');
  }

  return { handle, start: () => scheduler.start(), scheduler, startAnalysis, plan, publish, dataDir: join(dataDir) };
}
