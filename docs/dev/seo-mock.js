// Мок API модуля «Статьи для сайта» — только для проверки вёрстки без бэкенда.
// В рабочий кабинет не входит. Подключение в Playwright:
//   page.add_init_script(path='docs/dev/seo-mock.js')        # полный набор данных
//   page.add_init_script('window.__seoMockMode="empty"')     # до этого — пустые состояния
// seo.js использует window.__seoMock(path, method, data), если он определён.
(() => {
  const now = Date.now();
  const day = 86400000;
  const iso = (ms) => new Date(ms).toISOString();
  const wall = (ms) => iso(ms).slice(0, 11) + '10:00';
  const img = (id, role, generator = 'placeholder') => ({ id: `${id}-${role}`, role, type: 'image/svg+xml', generator, url: '/mark.svg' });
  const clusters = [
    ['Продвижение сайта на MODX', 2140, '', null, 'need_article'], ['Аудит сайта перед переездом', 1320, '', null, 'in_review'], ['SEO для интернет-магазина', 5800, '/uslugi/seo-magazina/', 14, 'strengthen'],
    ['Сколько стоит SEO', 3900, '/ceny/', 6, 'covered'], ['Ошибки в Яндекс Вебмастере', 2610, '', null, 'need_article'], ['Перелинковка сайта', 1880, '', null, 'need_article'],
    ['Семантическое ядро цена', 1440, '/uslugi/yadro/', 21, 'strengthen'], ['Продвижение в Google бесплатно', 990, '', null, 'rejected'],
  ].map(([name, demand, landingUrl, position, status], i) => ({ id: `c${i}`, name, demand, landingUrl, position, status, queries: Array.from({ length: 4 + i }, (_, j) => ({ q: j ? `${name.toLowerCase()} ${['цена', 'как', 'чек-лист', 'ошибки', 'пример', 'услуги', 'отзывы', 'настройка', 'гайд', 'москва', 'спб'][j % 11]}` : name.toLowerCase(), freq: Math.round(demand / (j + 1.5)), position: position ? position + j * 3 : null, url: landingUrl })) }));
  const pages = ['/', '/uslugi/', '/uslugi/seo-magazina/', '/uslugi/audit/', '/uslugi/yadro/', '/ceny/', '/blog/', '/blog/pereezd-sajta/', '/kontakty/', '/blog/staraya-statya/']
    .map((u, i) => ({ url: `https://ampseo.ru${u}`, title: ['Главная', 'Услуги', 'SEO для интернет-магазина', 'Аудит сайта', 'Семантическое ядро', 'Цены', 'Блог', 'Переезд сайта без потери позиций', 'Контакты', 'Старая статья без ссылок'][i], words: 300 + i * 170, depth: u.split('/').length - 2, inlinks: i === 9 ? 0 : 40 - i * 3, outlinks: 12 + (i % 5), kind: i === 0 ? 'home' : u.startsWith('/blog/') && i > 6 ? 'article' : i === 6 || i === 1 ? 'category' : i === 8 ? 'other' : 'service' }));
  const html = '<p>Смена CMS или домена — момент, когда сайт легче всего потерять в поиске. Соберите полную картину: какие страницы приносят трафик и <a href="/uslugi/audit/">как устроена перелинковка</a>.</p><h2>1. Выгрузите страницы с трафиком</h2><p>Возьмите данные Метрики и Search Console за 12 месяцев — подробнее в разделе <a href="/blog/pereezd-sajta/">«Переезд сайта без потери позиций»</a>.</p><ul><li>адреса и заголовки страниц;</li><li>цели и UTM-метки;</li><li>robots.txt и sitemap.xml.</li></ul><blockquote>Редиректы настраивайте до переключения DNS.</blockquote><table><thead><tr><th>Шаг</th><th>Срок</th></tr></thead><tbody><tr><td>Выгрузка страниц</td><td>1 день</td></tr><tr><td>Карта редиректов</td><td>2 дня</td></tr></tbody></table><p>Стоимость — на странице <a href="/ceny/">«Цены»</a>.</p>';
  const mk = (id, ci, title, status, extra = {}) => ({
    id, projectId: 'p', clusterId: `c${ci}`, clusterName: clusters[ci].name, status, failedPhase: null, title, slug: id, metaTitle: `${title} — Амплитуда`, metaDescription: 'Что проверить до смены CMS или домена, чтобы сохранить позиции и трафик.',
    lead: 'Короткий чек-лист для тех, кто переносит сайт и не хочет потерять поисковый трафик.', html, keywords: clusters[ci].queries.map((q) => q.q),
    links: [{ anchor: 'как устроена перелинковка', url: '/uslugi/audit/' }, { anchor: 'Переезд сайта без потери позиций', url: '/blog/pereezd-sajta/' }, { anchor: 'Цены', url: '/ceny/' }],
    generator: 'demo', revision: 1, scheduledAt: null, timeZone: 'Europe/Moscow', publishedAt: null, publishedUrl: '', publishMode: '', url: `https://ampseo.ru/blog/${id}/`, previewUrl: '/mark.svg',
    error: '', createdAt: iso(now - day), updatedAt: iso(now - 3600000), images: [img(id, 'cover'), img(id, 'hero')], imagesStale: false,
    history: [{ revision: 1, at: iso(now - day), target: 'both', generator: 'demo', title, notes: [] }], refinements: [], ...extra,
  });
  const full = () => ({
    site: { projectId: 'p', domain: 'ampseo.ru', articlesPath: '/blog/', cms: 'modx', webRoot: '/var/www/ampseo.ru/public_html', mode: 'review', perWeek: 3, publishDays: [1, 3, 5], publishTime: '10:00', enabled: false, guidelines: '', timeZone: 'Europe/Moscow', articlesUrl: 'https://ampseo.ru/blog/', nextSlots: [wall(now + day), wall(now + 4 * day), wall(now + 6 * day)] },
    scheduler: { enabled: false, mode: 'review', nextSlot: wall(now + day), nextAction: '', reason: 'Автопостинг выключен: статьи готовятся только по кнопке «Подобрать темы».' },
    connections: [
      { kind: 'metrika', status: 'connected', settings: { counterId: '12345678' }, hasSecret: true, checkedAt: iso(now - 7200000), error: '' },
      { kind: 'gsc', status: 'error', settings: { siteUrl: 'https://ampseo.ru/' }, hasSecret: true, error: 'Нет доступа к ресурсу', checkedAt: iso(now - day) },
      { kind: 'webmaster', status: 'off', settings: {}, hasSecret: false, checkedAt: null, error: '' },
      { kind: 'topvisor', status: 'unchecked', settings: { userId: '1001', projectId: '777' }, hasSecret: true, checkedAt: iso(now - 600000), error: '', note: 'Демо-режим (SEO_DEMO=1): реальная проверка не выполнялась.' },
      { kind: 'wordstat', status: 'off', settings: {}, hasSecret: false, checkedAt: null, error: '' },
      { kind: 'ssh', status: 'connected', settings: { host: 'ampseo.ru', port: '22', username: 'deploy', authType: 'key', parentId: '12' }, hasSecret: true, checkedAt: iso(now - 600000), error: '' },
    ],
    analysis: { id: 'an1', status: 'ready', source: 'mixed', finishedAt: iso(now - 5 * 3600000), summary: { pages: 214, indexed: 198, queries: 1380, clusters: 64, needArticle: 27, strengthen: 9, top10: 312, traffic30d: 4870, avgPosition: 18.4, orphans: 1, links: 640, positionsDate: '2026-12-07', notes: ['Страниц без входящих внутренних ссылок: 1.'], sources: { crawl: 'real', metrika: 'real', gsc: 'demo', webmaster: 'off', topvisor: 'demo', wordstat: 'demo' } } },
    clusters, pages,
    articles: [
      mk('audit-sajta', 1, 'Аудит сайта перед переездом: чек-лист из 12 шагов', 'review', { generator: 'zai', revision: 3, imagesStale: true, history: [{ revision: 1, at: iso(now - 2 * day), target: 'both', notes: [] }, { revision: 2, at: iso(now - day), target: 'text', notes: ['Добавь блок про сохранение целей Метрики'] }, { revision: 3, at: iso(now - 3600000), target: 'manual', title: 'Аудит сайта перед переездом: чек-лист из 12 шагов' }], refinements: [{ id: 'r1', target: 'text', note: 'Добавь блок про сохранение целей Метрики', createdAt: iso(now - day) }] }),
      mk('modx', 0, 'Продвижение сайта на MODX: что настроить до старта', 'review'),
      mk('webmaster', 4, 'Ошибки в Яндекс Вебмастере: как читать и что чинить первым', 'failed', { failedPhase: 'generate', error: 'Z.AI не ответил за 60 секунд. Попробуйте ещё раз.', html: '', lead: '', images: [] }),
      mk('magazin', 2, 'SEO для интернет-магазина: карточки, фильтры, категории', 'generating', { html: '', lead: '', images: [] }),
      mk('perelinkovka', 5, 'Перелинковка сайта: схема для блога и услуг', 'approved', { scheduledAt: wall(now + day) }),
      mk('snippet', 3, 'Что такое сниппет и как его улучшить', 'published', { publishedAt: iso(now - 3 * day), publishedUrl: 'https://ampseo.ru/blog/snippet/', publishMode: 'dry-run' }),
      mk('yadro', 6, 'Семантическое ядро: сколько стоит и из чего складывается цена', 'failed', { failedPhase: 'publish', error: 'SSH: нет прав на запись в /var/www/ampseo.ru/public_html/blog/', updatedAt: iso(now - day) }),
      mk('pereezd', 1, 'Переезд сайта без потери позиций', 'published', { publishedAt: iso(now - 9 * day), publishedUrl: 'https://ampseo.ru/blog/pereezd-sajta/', publishMode: 'ssh', remoteId: '412', targetType: 'modx-parent' }),
      mk('cena', 3, 'Сколько стоит SEO-продвижение в 2026 году: из чего складывается цена и как не переплатить', 'published', { publishedAt: iso(now - 14 * day), publishedUrl: 'https://ampseo.ru/blog/skolko-stoit-seo-prodvizhenie-v-2026-godu-iz-chego-skladyvaetsya-cena/', publishMode: 'ssh', remoteId: '398', targetType: 'modx-parent', siteChanged: true, siteCheckedAt: iso(now - 3600000) }),
    ],
    files: { '/var/www/ampseo.ru/public_html': [{ name: 'blog', type: 'dir' }, { name: 'assets', type: 'dir' }, { name: 'index.php', type: 'file', size: 1180 }, { name: 'robots.txt', type: 'file', size: 214 }] },
  });
  let M;
  const state = () => {
    if (M) return M;
    M = full();
    if (window.__seoMockMode === 'empty') { M.articles = []; M.analysis = null; M.clusters = []; M.pages = []; M.connections = M.connections.map((c) => ({ kind: c.kind, status: 'off', settings: {}, hasSecret: false, checkedAt: null, error: '' })); }
    return M;
  };
  const counts = (m) => ({ review: m.articles.filter((a) => a.status === 'review').length, approved: m.articles.filter((a) => a.status === 'approved').length, published: m.articles.filter((a) => a.status === 'published').length, generating: m.articles.filter((a) => a.status === 'generating').length, failed: m.articles.filter((a) => a.status === 'failed').length, failedGenerate: m.articles.filter((a) => a.status === 'failed' && a.failedPhase === 'generate').length, failedPublish: m.articles.filter((a) => a.status === 'failed' && a.failedPhase === 'publish').length });
  const strip = ({ html, history, refinements, cluster, ...rest }) => rest;
  const fail = (message) => { throw new Error(message); };

  // V2: цель публикации, автоопределение, ИИ и ключи (контракт — docs/SPEC_V2.md, раздел 5)
  const ai = { provider: 'zai', apiKey: { saved: true, mask: '••••1234', source: 'db' }, baseUrl: 'https://api.z.ai/api/paas/v4', baseUrlPreset: 'general',
    presets: { general: 'https://api.z.ai/api/paas/v4', coding: 'https://api.z.ai/api/coding/paas/v4' }, textModel: 'glm-5.3', reasoningEffort: 'high', maxTokens: 16384,
    images: { enabled: true, model: 'glm-image', monthlyLimit: 30 }, generator: 'zai', demo: false, updatedAt: iso(now - 2 * day), checkedAt: null, checkStatus: 'unchecked' };
  const detected = { cms: 'modx', webRoot: '/var/www/ampseo.ru/public_html', webRootDetected: true,
    candidates: [
      { type: 'modx-parent', settings: { parentId: 5, templateId: 3 }, title: 'Раздел «Статьи» (/stati/)', why: ['12 дочерних страниц похожи на статьи', 'Раздел /stati/ есть в sitemap — 14 URL'], recommended: true, stats: { children: 12 } },
      { type: 'modx-parent', settings: { parentId: 9 }, title: 'Раздел «Новости» (/news/)', why: ['Короткие новости, не статьи — подойдёт хуже'], recommended: false },
      { type: 'hook', settings: { transport: 'ssh', command: '' }, title: 'Свой обработчик', why: ['Если нужна особая логика выкладки'], recommended: false },
    ],
    postTypes: [], modxParents: [{ id: 5, pagetitle: 'Статьи', alias: 'stati', children: 12 }, { id: 9, pagetitle: 'Новости', alias: 'news', children: 31 }],
    staticDirs: [], sitemapSections: [{ path: '/stati/', count: 14 }, { path: '/news/', count: 31 }, { path: '/uslugi/', count: 9 }], notes: ['Шаблон статьи определён по существующим страницам: ID 3 «Статья».'] };
  const label = (t) => ({ 'wp-posts': 'WordPress · записи', 'wp-cpt-existing': 'WordPress · свой тип записей', 'wp-plugin': 'WordPress · плагин AMP Content', 'modx-parent': 'MODX · раздел-родитель', 'static-dir': 'Статический сайт · каталог', hook: 'Свой обработчик' }[t] || '');
  window.__seoMock = async (path, method = 'GET', data = {}) => {
    await new Promise((r) => setTimeout(r, 150));
    const m = state();
    if (path.startsWith('/settings/ai')) {
      if (path.endsWith('/check')) return data.apiKey === 'bad' ? { ok: false, error: 'Z.AI отклонил ключ (HTTP 401).' } : (ai.checkStatus = 'ok', { ok: true, model: ai.textModel, latencyMs: 840, note: 'Ключ работает.' });
      if (method === 'PUT') {
        if (data.apiKey === null) ai.apiKey = { saved: false, mask: '', source: 'none' };
        else if (data.apiKey) ai.apiKey = { saved: true, mask: `••••${data.apiKey.slice(-4)}`, source: 'db' };
        const { apiKey, images, ...rest } = data;
        Object.assign(ai, rest, { images: { ...ai.images, ...(images || {}) }, updatedAt: iso(Date.now()) });
      }
      return structuredClone(ai);
    }
    const [route, query = ''] = path.split('?');
    const q = new URLSearchParams(query);
    const parts = route.split('/').filter(Boolean);
    if (parts[1] === 'projects') {
      const rest = parts.slice(3).join('/');
      if (!rest) return structuredClone({ site: m.site, scheduler: { ...m.scheduler, enabled: m.site.enabled, mode: m.site.mode, reason: m.site.enabled ? '' : m.scheduler.reason, nextAction: m.site.enabled ? 'Опубликовать «Перелинковка сайта» тестово (без выкладки на сайт) в 2026-12-11 10:00' : null }, connections: m.connections, analysis: m.analysis, counts: counts(m), generator: 'demo', demo: true });
      if (rest === 'site') { m.site = { ...m.site, ...data }; return structuredClone(m.site); }
      if (rest === 'detect-target') { await new Promise((r) => setTimeout(r, 900)); return structuredClone(detected); }
      if (rest === 'target') { m.site.target = { type: data.type, label: label(data.type), configured: Boolean(data.type), settings: data.settings || {}, hasSecret: Boolean(data.secret) || Boolean(m.site.target?.hasSecret && data.secret !== null), checkedAt: null, status: 'unchecked', error: '' }; return structuredClone(m.site.target); }
      if (rest === 'target/check') { Object.assign(m.site.target, { status: 'connected', checkedAt: iso(Date.now()), error: '' }); return { ...structuredClone(m.site.target), note: 'Связь есть: раздел ID 5 доступен, шаблон 3 найден.' }; }
      if (rest === 'publish-target') return m.connections.find((c) => c.kind === 'ssh' && c.status === 'connected') ? { mode: 'dry-run', host: 'ampseo.ru', blocked: 'статьи сделаны демо-генератором — на настоящий сайт они не уходят.' } : { mode: 'dry-run', reason: 'SSH не настроен.' };
      if (rest.startsWith('connections/')) {
        const kind = parts[4];
        const c = m.connections.find((x) => x.kind === kind);
        if (parts[5] === 'check') { Object.assign(c, kind === 'gsc' ? { status: 'error', error: 'Нет доступа к ресурсу' } : { status: 'unchecked', note: 'Демо-режим (SEO_DEMO=1): реальная проверка не выполнялась.' }, { checkedAt: iso(Date.now()) }); return structuredClone(c); }
        if (method === 'DELETE') { Object.assign(c, { status: 'off', settings: {}, hasSecret: false, checkedAt: null, error: '' }); return { ok: true }; }
        Object.assign(c, { settings: data.settings, hasSecret: Boolean(data.secret) || c.hasSecret, status: 'unchecked', checkedAt: null, error: '' });
        return structuredClone(c);
      }
      if (rest === 'analysis') {
        if (method === 'POST') { const keep = full().analysis; m.analysis = { id: 'an2', status: 'running' }; setTimeout(() => { m.analysis = { ...keep, finishedAt: iso(Date.now()) }; m.clusters = full().clusters; m.pages = full().pages; }, 4000); return { id: 'an2', status: 'running' }; }
        return m.analysis;
      }
      if (rest === 'clusters') return structuredClone(m.clusters);
      if (rest.startsWith('clusters/') && parts[5] === 'restore') { const c = m.clusters.find((x) => x.id === parts[4]); c.status = 'need_article'; return structuredClone(c); }
      if (rest === 'pages') return m.pages;
      if (rest === 'links') { const url = q.get('url'); return m.pages.filter((p) => p.url !== url).slice(0, 6).map((p, i) => (i % 2 ? { fromUrl: p.url, toUrl: url, anchor: p.title.toLowerCase() } : { fromUrl: url, toUrl: p.url, anchor: p.title })); }
      if (rest === 'articles') return m.articles.filter((a) => !q.get('status') || a.status === q.get('status')).map(strip);
      if (rest === 'plan') {
        if (!m.analysis) fail('Сначала запустите анализ сайта.');
        const ids = data.clusterIds || m.clusters.filter((c) => c.status === 'need_article').slice(0, data.count).map((c) => c.id);
        const made = ids.map((cid) => { const c = m.clusters.find((x) => x.id === cid); c.status = 'planned'; return mk(`n${Date.now()}${cid}`, Number(cid.slice(1)), c.name, 'generating', { html: '', lead: '', images: [] }); });
        m.articles.push(...made);
        setTimeout(() => made.forEach((a) => Object.assign(a, { status: 'review', html, lead: 'Новая статья.', images: [img(a.id, 'cover'), img(a.id, 'hero')] })), 5000);
        return made.map(strip);
      }
      if (rest === 'refine') {
        const list = m.articles.filter((a) => a.status === 'review');
        if (data.remember) m.site.guidelines = [m.site.guidelines, data.note].filter(Boolean).join('\n');
        list.forEach((a) => { a.status = 'generating'; setTimeout(() => { a.status = 'review'; a.revision += 1; a.history.push({ revision: a.revision, at: iso(Date.now()), target: data.target, notes: [data.note] }); }, 4000); });
        return { count: list.length };
      }
      if (rest === 'ssh/exec') return { code: data.command.includes('fail') ? 1 : 0, stdout: `total 24\n-rw-r--r--  1 deploy www  1180 Dec  1 12:00 index.php\n-rw-r--r--  1 deploy www   214 Nov 20 09:10 robots.txt\n`, stderr: data.command.includes('fail') ? 'command failed\n' : '' };
      if (rest === 'ssh/files') {
        if (method === 'PUT') return { ok: true, backup: `~/.amp-content/backups/${Date.now()}/robots.txt` };
        const p = (q.get('path') || '/').replace(/\/+$/, '') || '/';
        if (/\.(txt|php|xml|html)$/.test(p)) return { path: p, content: 'User-agent: *\nDisallow: /manager/\nSitemap: https://ampseo.ru/sitemap.xml\n' };
        return { path: p, entries: m.files[p] || [{ name: 'index.html', type: 'file', size: 5120 }, { name: 'images', type: 'dir' }] };
      }
    }
    if (parts[1] === 'articles') {
      const a = m.articles.find((x) => x.id === parts[2]) || fail('Статья не найдена.');
      const action = parts[3];
      if (!action && method === 'GET') return structuredClone({ ...a, cluster: m.clusters.find((c) => c.id === a.clusterId) });
      if (!action && method === 'PUT') { const titleChanged = data.title !== a.title; Object.assign(a, data, { updatedAt: iso(Date.now()), imagesStale: a.imagesStale || titleChanged, revision: a.revision + 1 }); a.history.push({ revision: a.revision, at: a.updatedAt, target: 'manual', title: a.title }); return structuredClone(a); }
      if (action === 'regenerate') { a.status = 'generating'; setTimeout(() => { Object.assign(a, { status: 'review', failedPhase: null, error: '', html, lead: a.lead || 'Новая версия.', images: [img(a.id, 'cover'), img(a.id, 'hero')], imagesStale: false }); a.revision += 1; a.history.push({ revision: a.revision, at: iso(Date.now()), target: data.target, notes: data.note ? [data.note] : [] }); }, 4000); return strip(a); }
      if (action === 'approve') {
        if (!(a.status === 'review' || a.status === 'approved' || (a.status === 'failed' && a.failedPhase === 'publish'))) fail('Эту статью нельзя публиковать.');
        a.status = data.when === 'now' ? 'publishing' : 'approved';
        if (data.when === 'now') setTimeout(() => Object.assign(a, { status: 'published', failedPhase: null, error: '', publishedAt: iso(Date.now()), publishMode: 'dry-run', publishedUrl: `https://ampseo.ru/blog/${a.slug}/` }), 3000);
        else a.scheduledAt = m.site.nextSlots[0];
        return strip(a);
      }
      if (action === 'check-site') { a.siteCheckedAt = iso(Date.now()); return strip(a); }
      if (action === 'republish') { a.status = 'publishing'; setTimeout(() => Object.assign(a, { status: 'published', siteChanged: false, publishedAt: iso(Date.now()) }), 2500); return strip(a); }
      if (action === 'reject') { a.status = 'rejected'; const c = m.clusters.find((x) => x.id === a.clusterId); if (c) c.status = data.returnCluster ? 'need_article' : 'rejected'; return strip(a); }
    }
    fail(`Мок: неизвестный запрос ${method} ${path}`);
  };
})();
