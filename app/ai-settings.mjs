// «ИИ и ключи» кабинета: настройки Z.AI в БД (app_settings), ключ — AES-GCM (как seo/crypto).
// Env — запасной вариант: используется, только если в БД значения нет.
import { seal, unseal } from './seo/crypto.mjs';
import { publicHostname } from './seo/netguard.mjs';
import { guardedRequest } from './seo/publish.mjs';
import { usageCsv } from './ai-usage.mjs';

export const presets = { general: 'https://api.z.ai/api/paas/v4', coding: 'https://api.z.ai/api/coding/paas/v4' };
const efforts = ['low', 'high', 'max'];
const context = 'app/ai';
const envNumber = (value, fallback) => { const number = Number(value); return value !== undefined && value !== '' && Number.isInteger(number) ? number : fallback; };
const trimUrl = (url) => String(url || '').trim().replace(/\/+$/, '');

export function envAi(env = process.env) {
  const maxTokens = envNumber(env.SEO_MAX_TOKENS, 16384);
  return {
    apiKey: env.ZAI_API_KEY?.trim() || '', keySource: env.ZAI_API_KEY?.trim() ? 'env' : 'none',
    baseUrl: trimUrl(env.ZAI_BASE_URL) || presets.general,
    textModel: env.SEO_TEXT_MODEL?.trim() || 'glm-5.3',
    reasoningEffort: efforts.includes(env.SEO_REASONING_EFFORT) ? env.SEO_REASONING_EFFORT : 'low',
    maxTokens: maxTokens >= 1024 && maxTokens <= 131072 ? maxTokens : 16384,
    images: { enabled: env.SEO_IMAGE_PROVIDER !== 'none', model: 'glm-image', monthlyLimit: Math.max(0, envNumber(env.IRINOCHI_IMAGE_MONTHLY_LIMIT, 30)), explicit: false },
  };
}

// Текущий источник настроек (регистрирует createAiSettings); без него — только env (тесты модулей, CLI).
let source = null;
export const aiConfig = () => (source ? source() : envAi());
export const maskKey = (key) => (key ? `••••${String(key).slice(-4)}` : '');

// Проверочный запрос — только на публичный https-адрес (DNS проверяется при соединении, без редиректов).
const guardedFetch = async (url, options) => {
  const response = await guardedRequest({ method: options.method, url, headers: options.headers, body: options.body, timeout: 30_000 });
  return { ok: response.status >= 200 && response.status < 300, status: response.status, body: null };
};
// Ответ квоты Z.AI: level — уровень подписки; limits — окна: первый TOKENS_LIMIT — 5 часов, второй — неделя, TIME_LIMIT — инструменты MCP за месяц.
// Отчёт по счёту Z.AI (/api/biz/account/query-customer-account-report): availableBalance — доступно (без замороженного).
export function parseAccount(data, currency) {
  const money = (value) => (value === undefined || value === null || value === '' || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 100) / 100);
  const available = money(data.availableBalance) ?? money(data.balance);
  return { balance: available, total: money(data.balance), recharge: money(data.rechargeAmount), gift: money(data.giveAmount), spent: money(data.totalSpendAmount),
    frozen: money(data.frozenBalance), currency, source: 'Z.AI · счёт' };
}
export function parseQuota(data, now = Date.now()) {
  const level = String(data.level || data.planName || '').trim();
  let tokens = 0;
  const windows = data.limits.map((item) => {
    const kind = item.type === 'TIME_LIMIT' ? 'mcp' : tokens++ === 0 ? 'session' : 'week';
    const percent = Math.max(0, Math.min(100, Math.round(Number(item.percentage) || 0)));
    const reset = Number(item.nextResetTime) > 0 ? new Date(Number(item.nextResetTime)).toISOString() : null;
    const label = { session: 'Токены, окно 5 часов', week: 'Токены, неделя', mcp: 'Инструменты (поиск, MCP), месяц' }[kind];
    return { kind, label, percent, resetAt: reset, used: item.currentValue ?? null, limit: item.usage ?? null, remaining: item.remaining ?? null };
  });
  return { available: true, plan: level ? `GLM Coding ${level.charAt(0).toUpperCase()}${level.slice(1)}` : 'GLM Coding Plan', level, windows, source: 'Z.AI · квота подписки' };
}
const validKey = (value) => typeof value === 'string' && value.trim().length >= 8 && value.trim().length <= 500 && !/\s/.test(value.trim());

export function createAiSettings({ db, key, RequestError, http = guardedFetch, quotaHttp = guardedRequest, clock = Date.now, usage = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '{}', secret BLOB, updated_at TEXT
  )`);
  const fail = (status, message) => { throw new RequestError(status, message); };
  const row = () => db.prepare("SELECT * FROM app_settings WHERE key = 'ai'").get();
  const stored = () => { try { return JSON.parse(row()?.value || '{}'); } catch { return {}; } };
  function storedKey() {
    const blob = row()?.secret;
    if (!blob) return '';
    try { return unseal(key, context, blob); } catch { return ''; }
  }
  function effective() {
    const env = envAi();
    const value = stored();
    const dbKey = storedKey();
    const images = value.images || {};
    return {
      apiKey: dbKey || env.apiKey, keySource: dbKey ? 'db' : env.keySource,
      baseUrl: value.baseUrl || env.baseUrl, textModel: value.textModel || env.textModel,
      reasoningEffort: value.reasoningEffort || env.reasoningEffort, maxTokens: value.maxTokens || env.maxTokens,
      images: {
        enabled: images.enabled ?? env.images.enabled, model: images.model || env.images.model,
        monthlyLimit: images.monthlyLimit ?? env.images.monthlyLimit, explicit: images.enabled !== undefined,
      },
      checkedAt: value.checkedAt || null, checkStatus: value.checkStatus || 'unchecked',
    };
  }
  source = effective;

  // Остаток — расчётный (для оплаты по токенам у Z.AI нет API баланса): пакет − потрачено с даты начала периода. Квота подписки — quota().
  function balance() {
    const value = stored();
    if (!value.tokenPackage) return null;
    const periodStart = value.periodStart || '0000-01-01';
    const spent = usage ? usage.spentSince(periodStart) : { tokensIn: 0, tokensOut: 0, images: 0 };
    const spentTokens = spent.tokensIn + spent.tokensOut;
    return { estimated: true, tokenPackage: value.tokenPackage, periodStart: value.periodStart || null, spentTokens, images: spent.images,
      remaining: value.tokenPackage - spentTokens, note: 'Остаток расчётный: пакет минус токены, учтённые сервисом с даты начала периода. Баланс при оплате по токенам Z.AI по API не отдаёт.' };
  }

  // Тариф и квота Z.AI по API: метод мониторинга /api/monitor/usage/quota/limit (им пользуется официальный плагин
  // glm-plan-usage; в справочнике API не описан). Отвечает для ключей GLM Coding Plan; ключ — в заголовке без «Bearer».
  // Для оплаты по токенам метода баланса нет — тогда показываем расчётный остаток. Кеш 5 минут.
  let quotaCache = null;
  async function quota({ refresh = false } = {}) {
    const value = effective();
    if (!value.apiKey) return { available: false, note: 'Ключ Z.AI не задан.' };
    if (process.env.SEO_DEMO === '1') return { available: false, note: 'Демо-режим: запросы к Z.AI отключены.' };
    if (!refresh && quotaCache && clock() - quotaCache.at < 300_000 && quotaCache.key === value.apiKey) return quotaCache.data;
    const cn = /(^|\.)bigmodel\.cn$/.test(URL.parse(value.baseUrl)?.hostname || '');
    const host = cn ? 'https://open.bigmodel.cn' : 'https://api.z.ai';
    const get = async (path, auth) => {
      const response = await quotaHttp({ method: 'GET', url: `${host}${path}`, headers: { Authorization: auth, Accept: 'application/json' }, timeout: 15_000 });
      let body = null;
      try { body = JSON.parse(response.text || ''); } catch {}
      return { status: response.status, body };
    };
    // Остаток денег на счёте (оплата по токенам) и квота подписки GLM Coding Plan — два независимых запроса.
    const [account, plan] = await Promise.all([
      get('/api/biz/account/query-customer-account-report', `Bearer ${value.apiKey}`).catch(() => null),
      get('/api/monitor/usage/quota/limit', value.apiKey).catch(() => null),
    ]);
    const limits = plan?.status === 200 && Array.isArray(plan.body?.data?.limits) ? plan.body.data.limits : null;
    let data = limits ? parseQuota(plan.body.data, clock()) : { available: false };
    const report = account?.status === 200 && account.body?.data && typeof account.body.data === 'object' ? account.body.data : null;
    if (report) data.account = parseAccount(report, cn ? 'CNY' : 'USD');
    if (!data.available && !data.account) {
      data.note = [account?.status, plan?.status].includes(401) ? 'Z.AI отклонил ключ при запросе баланса (HTTP 401).'
        : !account && !plan ? 'Z.AI не ответил на запрос баланса.'
        : 'Z.AI не отдал баланс для этого ключа — ниже расчётный остаток.';
    }
    data.checkedAt = new Date(clock()).toISOString();
    quotaCache = { at: clock(), key: value.apiKey, data };
    return data;
  }

  function view() {
    const value = effective();
    const preset = Object.entries(presets).find(([, url]) => url === value.baseUrl)?.[0] || 'custom';
    const demo = process.env.SEO_DEMO === '1';
    return {
      provider: 'zai',
      apiKey: { saved: Boolean(value.apiKey), mask: maskKey(value.apiKey), source: value.keySource },
      baseUrl: value.baseUrl, baseUrlPreset: preset, presets,
      textModel: value.textModel, reasoningEffort: value.reasoningEffort, maxTokens: value.maxTokens,
      images: { enabled: value.images.enabled, model: value.images.model, monthlyLimit: value.images.monthlyLimit },
      generator: value.apiKey && !demo ? 'zai' : 'demo', demo,
      updatedAt: row()?.updated_at || null, checkedAt: value.checkedAt, checkStatus: value.checkStatus,
      tokenPackage: stored().tokenPackage || null, periodStart: stored().periodStart || null, balance: balance(),
    };
  }

  function save(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Некорректные данные настроек.');
    const value = stored();
    const text = (name, max, pattern, message) => {
      if (data[name] === undefined) return;
      if (data[name] === null || data[name] === '') { delete value[name]; return; }
      if (typeof data[name] !== 'string' || data[name].trim().length > max || !pattern.test(data[name].trim())) fail(400, message);
      value[name] = data[name].trim();
    };
    if (data.baseUrlPreset !== undefined && data.baseUrlPreset !== 'custom') {
      if (!presets[data.baseUrlPreset]) fail(400, 'Адрес API: обычный, Coding Plan или свой.');
      value.baseUrl = presets[data.baseUrlPreset];
    }
    if (data.baseUrl !== undefined && data.baseUrl !== null && data.baseUrl !== '') {
      const url = URL.parse(String(data.baseUrl).trim());
      if (!url || url.protocol !== 'https:' || url.username || url.password || String(data.baseUrl).length > 300) fail(400, 'Адрес API — https-адрес, например https://api.z.ai/api/paas/v4.');
      if (!publicHostname(url.hostname) || (url.port && url.port !== '443')) fail(400, 'Адрес API — публичный домен на стандартном порту (IP-адреса и внутренние имена не подходят).');
      value.baseUrl = trimUrl(url.href);
    } else if (data.baseUrl === null || data.baseUrl === '') delete value.baseUrl;
    text('textModel', 60, /^[\w.:-]+$/, 'Модель текстов — латиница, цифры, точка и дефис (например glm-5.3).');
    if (data.reasoningEffort !== undefined) { if (!efforts.includes(data.reasoningEffort)) fail(400, 'Глубина рассуждения: low, high или max.'); value.reasoningEffort = data.reasoningEffort; }
    if (data.maxTokens !== undefined) {
      if (!Number.isInteger(data.maxTokens) || data.maxTokens < 1024 || data.maxTokens > 131072) fail(400, 'Лимит ответа — целое число от 1024 до 131072.');
      value.maxTokens = data.maxTokens;
    }
    if (data.images !== undefined) {
      const images = data.images;
      if (!images || typeof images !== 'object' || Array.isArray(images)) fail(400, 'Некорректные настройки картинок.');
      value.images = { ...(value.images || {}) };
      if (images.enabled !== undefined) { if (typeof images.enabled !== 'boolean') fail(400, 'Картинки: включены или выключены.'); value.images.enabled = images.enabled; }
      if (images.model !== undefined) {
        if (typeof images.model !== 'string' || !/^[\w.:-]{1,60}$/.test(images.model.trim())) fail(400, 'Модель картинок — латиница, цифры, точка и дефис.');
        value.images.model = images.model.trim();
      }
      if (images.monthlyLimit !== undefined) {
        if (!Number.isInteger(images.monthlyLimit) || images.monthlyLimit < 0 || images.monthlyLimit > 1000) fail(400, 'Месячный лимит картинок — от 0 до 1000.');
        value.images.monthlyLimit = images.monthlyLimit;
      }
    }
    if (data.tokenPackage !== undefined) {
      if (data.tokenPackage === null || data.tokenPackage === 0) delete value.tokenPackage;
      else if (!Number.isInteger(data.tokenPackage) || data.tokenPackage < 0 || data.tokenPackage > 1e12) fail(400, 'Пакет токенов — целое число токенов.');
      else value.tokenPackage = data.tokenPackage;
    }
    if (data.periodStart !== undefined) {
      if (data.periodStart === null || data.periodStart === '') delete value.periodStart;
      else if (typeof data.periodStart !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.periodStart) || Number.isNaN(Date.parse(data.periodStart))) fail(400, 'Дата начала периода — ГГГГ-ММ-ДД.');
      else value.periodStart = data.periodStart;
    }
    let secret = row()?.secret ?? null;
    let keyChanged = false;
    if (data.apiKey === null) { secret = null; keyChanged = true; }
    else if (data.apiKey !== undefined && data.apiKey !== '') {
      if (!validKey(data.apiKey)) fail(400, 'API-ключ — строка без пробелов, от 8 до 500 символов.');
      secret = seal(key, context, data.apiKey.trim());
      keyChanged = true;
    }
    if (keyChanged) { delete value.checkedAt; delete value.checkStatus; }
    db.prepare(`INSERT INTO app_settings (key, value, secret, updated_at) VALUES ('ai', ?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, secret = excluded.secret, updated_at = excluded.updated_at`)
      .run(JSON.stringify(value), secret, new Date(clock()).toISOString());
    return view();
  }

  // Тестовый запрос: минимальный chat/completions. Ключ уходит только на настроенный https-адрес API.
  async function check(data = {}) {
    if (data.apiKey !== undefined && data.apiKey !== null && data.apiKey !== '' && !validKey(data.apiKey)) fail(400, 'API-ключ — строка без пробелов, от 8 до 500 символов.');
    const value = effective();
    const apiKey = data.apiKey?.trim() || value.apiKey;
    if (!apiKey) return { ok: false, error: 'Ключ не сохранён. Вставьте API-ключ Z.AI.' };
    if (process.env.SEO_DEMO === '1') return { ok: false, demo: true, error: 'Демо-режим (SEO_DEMO=1): запросы к Z.AI отключены, проверка не выполнялась.' };
    const started = clock();
    let result;
    try {
      const response = await http(`${value.baseUrl}/chat/completions`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: value.textModel, messages: [{ role: 'user', content: 'Ответь одним словом: ок' }], max_tokens: 16, stream: false }),
      });
      await response.body?.cancel?.();
      result = response.ok
        ? { ok: true, model: value.textModel, latencyMs: clock() - started, note: 'Ключ работает.' }
        : { ok: false, error: { 401: 'Z.AI отклонил ключ (HTTP 401).', 403: 'Z.AI ограничил доступ (HTTP 403): проверьте права ключа или тариф.', 404: 'Z.AI не нашёл модель или адрес API (HTTP 404).', 429: 'Z.AI ограничил запросы или закончился баланс (HTTP 429).' }[response.status] || `Z.AI вернул ошибку HTTP ${response.status}.` };
    } catch {
      result = { ok: false, error: 'Z.AI не ответил. Проверьте адрес API и доступ в интернет с сервера.' };
    }
    if (!data.apiKey?.trim()) {
      const stored_ = stored();
      stored_.checkedAt = new Date(clock()).toISOString();
      stored_.checkStatus = result.ok ? 'ok' : 'error';
      db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES ('ai', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(stored_), new Date(clock()).toISOString());
    }
    return result;
  }

  async function handle(req, res, path, { readJson, json }) {
    if (path === '/api/settings/ai') {
      if (req.method === 'GET') return json(res, view());
      if (req.method === 'PUT') return json(res, save(await readJson(req)));
      fail(405, 'Метод не поддерживается.');
    }
    // GET /api/settings/ai/usage?from=ГГГГ-ММ-ДД&to=ГГГГ-ММ-ДД&projectId=…[&format=csv]
    if (path === '/api/settings/ai/usage' && req.method === 'GET') {
      const url = new URL(req.url, 'http://local');
      const day = (value, fallback) => { const text = value || fallback; if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text))) fail(400, 'Период — даты ГГГГ-ММ-ДД.'); return text; };
      const to = day(url.searchParams.get('to'), new Date(clock()).toISOString().slice(0, 10));
      const from = day(url.searchParams.get('from'), new Date(Date.parse(to) - 29 * 86_400_000).toISOString().slice(0, 10));
      if (from > to) fail(400, 'Начало периода позже конца.');
      const projectId = url.searchParams.get('projectId') || '';
      if (projectId && !/^[\w-]{1,64}$/.test(projectId)) fail(400, 'Неизвестный сайт.');
      const report = usage ? usage.report({ from, to, projectId }) : { from, to, days: [], byProject: [], byKind: [], totals: { tokensIn: 0, tokensOut: 0, images: 0, requests: 0 } };
      if (url.searchParams.get('format') === 'csv') {
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="ai-usage-${from}-${to}.csv"`, 'Cache-Control': 'no-store' });
        return res.end(usageCsv(report));
      }
      return json(res, { ...report, projects: db.prepare('SELECT id, name FROM projects ORDER BY name').all(), balance: balance() });
    }
    if (path === '/api/settings/ai/quota' && req.method === 'GET') {
      const url = new URL(req.url, 'http://local');
      return json(res, { ...(await quota({ refresh: url.searchParams.get('refresh') === '1' })), balance: balance() });
    }
    if (path === '/api/settings/ai/check' && req.method === 'POST') {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) { length += chunk.length; if (length > 10_000) fail(413, 'Данные слишком велики.'); chunks.push(chunk); }
      const text = Buffer.concat(chunks).toString('utf8').trim();
      let data = {};
      if (text) { try { data = JSON.parse(text); } catch { fail(400, 'Не удалось прочитать данные формы.'); } }
      return json(res, await check(data && typeof data === 'object' ? data : {}));
    }
    fail(404, 'Страница не найдена.');
  }

  return { view, save, check, effective, handle, quota, balance, close: () => { if (source === effective) source = null; } };
}
