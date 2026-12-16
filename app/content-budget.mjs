import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { usageContext } from './ai-usage.mjs';
import { publicationTimeZone, wallMinute } from './time-zone.mjs';

const scope = new AsyncLocalStorage();
const micro = 1_000_000;
// USD per million tokens. https://docs.z.ai/guides/overview/pricing
const prices = new Map([
  ['glm-5.3', {input:1.4, cached:0.26, output:4.4}],
  ['glm-5.3-flash', {input:0.15, cached:0.03, output:0.5}],
]);
const maxContextTokens = 1_048_576;

export function beforeTextRequest(provider, model, maxTokens) {
  if (provider === 'ollama' || (provider === 'zai' && model === 'glm-4.5-flash')) return null;
  const context = scope.getStore();
  if (!context) throw new Error('Для платного запроса требуется бюджет проекта.');
  return context.reserve(provider, model, maxTokens);
}

export function createContentBudget(db, transaction, RequestError, {
  usdRub = Number(process.env.ZAI_USD_RUB ?? 100), clock = Date.now,
} = {}) {
  if (!Number.isFinite(usdRub) || usdRub <= 0 || usdRub > 100000) throw new Error('Invalid ZAI_USD_RUB');
  db.exec(`CREATE TABLE IF NOT EXISTS content_budget_limits (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, rub INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS content_budget_calls (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      month TEXT NOT NULL, model TEXT NOT NULL, amount_micro INTEGER NOT NULL,
      state TEXT NOT NULL, created_at TEXT NOT NULL, usd_rub REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS content_budget_month ON content_budget_calls(project_id,month);`);
  const getLimit = db.prepare('SELECT rub FROM content_budget_limits WHERE project_id=?');
  const getUsage = db.prepare(`SELECT
    COALESCE(SUM(CASE WHEN state='charged' THEN amount_micro ELSE 0 END),0) AS charged,
    COALESCE(SUM(CASE WHEN state='held' THEN amount_micro ELSE 0 END),0) AS held
    FROM content_budget_calls WHERE project_id=? AND month=?`);
  const add = db.prepare('INSERT INTO content_budget_calls VALUES (?,?,?,?,?,?,?,?)');
  const settle = db.prepare("UPDATE content_budget_calls SET amount_micro=?, state='charged' WHERE id=? AND state='held'");
  function amounts(projectId) {
    const month = wallMinute(clock(),publicationTimeZone).slice(0,7);
    const limit = getLimit.get(projectId)?.rub ?? 1000;
    const {charged, held} = getUsage.get(projectId,month);
    return {month,limit,charged,held,available:Math.max(0,limit*micro-charged-held)};
  }
  function view(projectId) {
    const {month,limit,charged,held,available} = amounts(projectId);
    return {month,limitRub:limit,spentRub:charged/micro,reservedRub:held/micro,remainingRub:available/micro,usdRub};
  }
  function setLimit(projectId,rub) {
    if (!Number.isSafeInteger(rub) || rub < 0 || rub > 1000000) throw new RequestError(400,'Укажите бюджет проекта в рублях от 0 до 1 000 000.');
    const {held,charged} = amounts(projectId);
    if (rub*micro < held+charged) throw new RequestError(409,'Новый бюджет ниже расхода и резерва за текущий месяц.');
    db.prepare('INSERT INTO content_budget_limits VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET rub=excluded.rub').run(projectId,rub);
  }
  // Caller holds BEGIN IMMEDIATE. Text and image requests share this check.
  function record(projectId,model,amount,state) {
    const {month,available} = amounts(projectId);
    if (amount > available) throw new RequestError(429,'Месячного денежного бюджета проекта недостаточно для запроса. Изменить бюджет можно в разделе «Тариф и остаток».');
    const id = randomUUID();
    add.run(id,projectId,month,model,amount,state,new Date(clock()).toISOString(),usdRub);
    return id;
  }
  function reserve(projectId,provider,model,maxTokens) {
    const price = provider === 'zai' && prices.get(model);
    if (!price) throw new RequestError(503,'Цена этой модели ещё не настроена. Платная генерация остановлена.');
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 131072) throw new Error('Invalid output token limit');
    // The upstream context limit bounds billable input, including chat framing.
    // Reserve the uncached rate and the exact requested output ceiling.
    const cost = (input,cached,output) => Math.ceil(((input-cached)*price.input + cached*price.cached + output*price.output)*usdRub);
    const ceiling = cost(maxContextTokens,0,maxTokens);
    const id = transaction(() => record(projectId,model,ceiling,'held'));
    return {
      rejected: () => settle.run(0,id),
      usage(usage) {
        const input = usage?.prompt_tokens;
        const output = usage?.completion_tokens;
        const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0;
        if (![input,cached,output].every(n => Number.isSafeInteger(n) && n >= 0) ||
            cached > input || input > maxContextTokens || output > maxTokens) return;
        settle.run(cost(input,cached,output),id);
      },
    };
  }
  return {view,setLimit,
    // Расход ИИ (ai_usage) пишется с проектом пакета.
    run:(projectId,call) => usageContext.run({projectId}, () => scope.run({reserve:(provider,model,maxTokens) => reserve(projectId,provider,model,maxTokens)},call)),
    debitImage:projectId => record(projectId,'glm-image',Math.ceil(0.015*usdRub*micro),'charged'),
    rejectImage:id => db.prepare("UPDATE content_budget_calls SET amount_micro=0 WHERE id=? AND model='glm-image' AND state='charged'").run(id),
  };
}
