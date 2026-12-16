import { aiConfig } from './ai-settings.mjs';
import { recordUsage, tokensOf } from './ai-usage.mjs';
import { beforeTextRequest } from './content-budget.mjs';

const providers = {
  zai: { name: 'Z.AI', env: 'ZAI_API_KEY', model: 'glm-4.5-flash', url: 'https://api.z.ai/api/paas/v4/chat/completions' },
  ollama: { name: 'Ollama', model: 'qwen2.5:7b', url: 'http://127.0.0.1:11434/api/chat' },
  groq: { name: 'Groq', env: 'GROQ_API_KEY', model: 'openai/gpt-oss-20b', url: 'https://api.groq.com/openai/v1/chat/completions' },
  openai: { name: 'OpenAI', env: 'OPENAI_API_KEY', model: 'gpt-4.1-mini', url: 'https://api.openai.com/v1/chat/completions' },
};

// Провайдер, модель и ключ определяются на лету (refreshProvider): сохранённый в «ИИ и ключи» ключ Z.AI главнее env,
// иначе — как раньше по IRINOCHI_AI_PROVIDER / GROQ_API_KEY / OPENAI_API_KEY. ES-привязки обновляются у импортирующих модулей.
export let provider = 'none';
export let providerName = '';
export let model = '';
export let mode = 'unavailable';
let config = null;
const envProvider = () => {
  const value = process.env.IRINOCHI_AI_PROVIDER?.trim().toLowerCase() ||
    (process.env.GROQ_API_KEY?.trim() ? 'groq' : process.env.OPENAI_API_KEY?.trim() ? 'openai' : 'none');
  return value === 'demo' ? 'none' : value;
};
if (envProvider() !== 'none' && !Object.hasOwn(providers, envProvider())) throw new Error('IRINOCHI_AI_PROVIDER must be zai, groq, openai, ollama or none.');
{
  const startup = providers[envProvider()];
  if (startup?.env && envProvider() !== 'zai' && !process.env[startup.env]?.trim()) throw new Error(`${startup.env} is required for ${startup.name}.`);
}
const currentKey = () => (provider === 'zai' ? aiConfig().apiKey : process.env[config?.env]?.trim() || '');
const currentUrl = () => (provider === 'zai' ? `${aiConfig().baseUrl}/chat/completions` : config.url);

export function refreshProvider() {
  const ai = aiConfig();
  provider = ai.keySource === 'db' ? 'zai' : envProvider();
  config = providers[provider] || null;
  providerName = config?.name || '';
  model = !config ? '' : provider === 'zai' ? process.env.ZAI_MODEL?.trim() || ai.textModel : process.env[`${provider.toUpperCase()}_MODEL`]?.trim() || config.model;
  mode = config && (!config.env || currentKey()) ? 'ai' : 'unavailable';
  return { provider, providerName, model, mode };
}
refreshProvider();

export class ProviderRateLimit extends Error {
  constructor(retryAt) {
    super(`${providerName} временно ограничил генерацию.`);
    this.retryAt = retryAt;
  }
}

export const channels = { telegram: 'Telegram', vk: 'ВКонтакте', instagram: 'Instagram', dzen: 'Дзен', article: 'Статья для сайта' };

const normalize = (text) => text.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function similar(left, right) {
  const a = normalize(left);
  const b = normalize(right);
  if (a === b) return true;
  const first = new Set(a.split(' '));
  const second = new Set(b.split(' '));
  const overlap = [...first].filter((word) => second.has(word)).length;
  return overlap / (first.size + second.size - overlap) >= 0.75;
}

export function markTopics(topics, history) {
  const seen = [...history];
  return topics.map((title) => {
    const duplicate = seen.find((previous) => similar(title, previous)) || '';
    seen.push(title);
    return { title, duplicate };
  });
}

function numericComparisons(text) {
  const pattern = /(?<![\p{L}\p{N}])(?:с|от)\s+(\d+(?:[.,]\d+)?)\s+(?:до|по)\s+(\d+(?:[.,]\d+)?)(?!\d)/giu;
  return Array.from(text.matchAll(pattern), match => ({
    from:Number(match[1].replace(',', '.')), to:Number(match[2].replace(',', '.')), words:match[0],
  }));
}

function conflictingComparison(result, material) {
  const source = [material.context, material.actions, material.result].flatMap(numericComparisons);
  const texts = Array.isArray(result?.topics) ? result.topics :
    Array.isArray(result?.posts) ? result.posts.flatMap(post => Object.values(post ?? {})) : [result?.text];
  for (const candidate of texts.filter(text => typeof text === 'string').flatMap(numericComparisons)) {
    if (source.some(pair => pair.from === candidate.from && pair.to === candidate.to)) continue;
    const original = source.find(pair => pair.from === candidate.from || pair.to === candidate.to);
    if (original) return { draft:candidate.words, source:original.words };
  }
}

async function ask(system, data, schema, maxTokens) {
  const first = await askModel(system, data, schema, maxTokens);
  if (!data.sourceMaterial) return first;
  const conflict = conflictingComparison(first, data.sourceMaterial);
  if (!conflict) return first;
  const corrected = await askModel(system + ' В предыдущем ответе смешаны числовые показатели. Проверь единицы, период и принадлежность чисел. Используй сравнение из источника или опусти его.', { ...data, conflict }, schema, maxTokens);
  if (conflictingComparison(corrected, data.sourceMaterial)) throw new Error('Модель смешала числовые показатели материала. Повторите генерацию.');
  return corrected;
}

async function askModel(system, data, schema, requestedTokens) {
  refreshProvider();
  if (!config) throw new Error('Для этого проекта не подключён ИИ.');
  const maxTokens = provider === 'zai' ? Math.min(requestedTokens, aiConfig().maxTokens) : requestedTokens;
  const local = provider === 'ollama';
  const instruction = local || provider === 'zai' ? `${system}\nВерни JSON по схеме ${JSON.stringify(schema)}. Заполни каждое обязательное поле содержательным текстом на русском языке.` : system;
  const messages = [{ role: 'system', content: instruction }, { role: 'user', content: JSON.stringify(data) }];
  const settings = provider === 'openai' ? { store: false } : {};
  if (provider === 'groq' && /^openai\/gpt-oss-(20|120)b$/.test(model)) settings.reasoning_effort = 'low';
  const apiKey = currentKey();
  if (config.env && !apiKey) throw new Error(`Не сохранён API-ключ ${providerName}: добавьте его в разделе «ИИ и ключи».`);
  const budget = beforeTextRequest(provider, model, maxTokens);
  const response = await fetch(currentUrl(), {
    method: 'POST',
    headers: { ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), 'Content-Type': 'application/json' },
    body: JSON.stringify(local ? {
      model, messages, stream: false, format: schema,
      options: { num_ctx: 8192, num_predict: Math.min(4096, maxTokens), temperature: 0.35 },
    } : provider === 'zai' ? {
      model, messages, response_format: { type: 'json_object' },
      max_tokens: maxTokens,
      ...(model.startsWith('glm-5') ? { reasoning_effort: aiConfig().reasoningEffort } : { thinking: { type: 'disabled' } }),
    } : {
      model, messages,
      response_format: { type: 'json_schema', json_schema: { name: 'content_result', strict: true, schema } },
      max_completion_tokens: maxTokens,
      ...settings,
    }),
    signal: AbortSignal.timeout(local ? 240_000 : schema.properties.article ? 180_000 : 65_000),
  }).catch(() => { throw new Error(local ? 'Ollama не ответила. Откройте Ollama на компьютере и повторите генерацию.' : `${providerName} не ответил. Проверьте доступ к API с сервера и повторите попытку.`); });

  if (!response.ok) {
    if ([400,401,403,404,413,422,429].includes(response.status)) budget?.rejected();
    if (response.status === 429 && provider === 'groq') {
      const value = response.headers.get('retry-after')?.trim();
      const seconds = value && Number(value);
      const delay = typeof seconds === 'number' && Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
      throw new ProviderRateLimit(Date.now() + Math.min(86_400_000, Math.max(1000, Number.isFinite(delay) ? delay : 60_000)));
    }
    const messages = {
      401: `${providerName} отклонил ключ. Проверьте ключ в разделе «ИИ и ключи» (или ${config.env}).`,
      403: `${providerName} ограничил доступ к API. Проверьте права ключа и доступ модели.`,
      404: `${providerName} не нашёл выбранную модель. Проверьте настройки модели.`,
      413: 'Задание слишком длинное для модели. Сократите описание проекта или задание.',
      429: `${providerName} ограничил запросы. Проверьте лимиты и баланс API, затем повторите попытку.`,
    };
    throw new Error(messages[response.status] || `${providerName} вернул ошибку ${response.status}. Повторите попытку.`);
  }
  const result = await response.json();
  recordUsage({ kind: 'package', model, ...tokensOf(result?.usage ?? (result?.prompt_eval_count !== undefined ? { prompt_tokens: result.prompt_eval_count, completion_tokens: result.eval_count } : null)) });
  budget?.usage(result.usage);
  const choice = local ? { finish_reason: result.done_reason, message: result.message } : result.choices?.[0];
  if (choice?.finish_reason !== 'stop' || !choice.message?.content) throw new Error('Модель не вернула полный результат. Повторите попытку.');
  try { return JSON.parse(choice.message.content); }
  catch { throw new Error('Модель вернула ответ в неожиданном формате. Повторите попытку.'); }
}

export async function createPlan(project, brief, supplied, count, history) {
  const needed = count - supplied.length;
  if (!needed) return supplied;

  const { material, ...profile } = project;
  const result = await ask(
    material ? 'Ты редактор кейсов. Прочитай исходный материал. Придумай заданное число разных заголовков для публикаций именно об этом случае. В каждом заголовке назови конкретный предмет, действие или наблюдение из источника. Выбери неповторяющиеся детали. Избегай общих заголовков, которые подошли бы любому проекту отрасли. Сохрани смысл и принадлежность фактов и чисел. Заголовки на русском, до 140 символов.' : 'Ты русскоязычный редактор соцсетей. Составь ровно заданное количество самостоятельных тем для контент-плана. Учитывай задание, аудиторию и факты проекта. Не повторяй ранее использованные и переданные готовые темы. Если передан материал, опирайся на его факты. Каждая тема должна освещать отдельную содержательную деталь. Не выдумывай акции, гарантии, цены или реальные кейсы. Заголовок каждой темы до 140 символов.',
    { ...(material ? { sourceMaterial: material } : {}), project:profile, brief, supplied, previouslyUsed: provider === 'openai' ? history : history.slice(0, 20), count: needed },
    { type: 'object', additionalProperties: false, required: ['topics'], properties: { topics: {
      type: 'array', ...(provider === 'ollama' ? { minItems: needed, maxItems: needed } : {}), items: { type: 'string' },
    } } },
    3500,
  );
  const generated = Array.isArray(result?.topics) ? result.topics.filter((title) => typeof title === 'string').map((title) => title.trim().slice(0, 180)).filter(Boolean) : [];
  if (generated.length !== needed) throw new Error('Модель вернула другое количество тем. Повторите подбор.');
  return [...supplied, ...generated];
}

export async function editorialReview(text) {
  const schema = {type:'object', additionalProperties:false, required:['notes'], properties:{
    notes:{type:'array',items:{type:'object',additionalProperties:false,required:['quote','advice'],properties:{
      quote:{type:'string'}, advice:{type:'string'}
    }}}
  }};
  const result = await ask('Ты редактор русскоязычного текста. Найди до трёх шаблонных оборотов, повторов или слишком общих утверждений в материале. Для каждого замечания приведи точную короткую цитату из текста и конкретный совет в одном предложении. Если замечаний нет, верни пустой массив notes. Не оценивай процент уникальности и не утверждай, что искал источники в интернете.', {text}, schema, 1400);
  if (!Array.isArray(result?.notes)) throw new Error('ИИ вернул неполный разбор. Повторите проверку.');
  return result.notes.filter(note => typeof note?.quote === 'string' && note.quote.trim() && text.includes(note.quote) && typeof note.advice === 'string' && note.advice.trim()).slice(0,3).map(note => ({quote:note.quote.slice(0,250),advice:note.advice.slice(0,500)}));
}

function nearlySamePost(a, b) {
  const words = text => normalize(text.replace(/#[\p{L}\p{N}_]+/gu, '')).split(' ');
  const first = words(a), second = words(b);
  if (first.join(' ') === second.join(' ')) return true;
  if (Math.min(first.length, second.length) < 12) return false;
  const triples = list => new Set(list.slice(2).map((_, i) => list.slice(i, i + 3).join(' ')));
  const left = triples(first), right = triples(second);
  const common = [...left].filter(phrase => right.has(phrase)).length;
  return 2 * common / (left.size + right.size) >= 0.78;
}

export async function rewritePost({project, brief, title, channels:selectedChannels, drafts, note}) {
  const {material, ...profile} = project;
  const schema = {type:'object',additionalProperties:false,required:['text'],properties:{text:{type:'string'}}};
  const system = 'Ты редактор. Отредактируй текст draft для одной соцсети по заданию instruction. Это задание определяет стиль и имеет приоритет над обычным тоном проекта. Если просят деловой стиль, используй нейтральные точные формулировки, убери разговорные обороты и декоративные эмодзи. Для точечной правки сохрани всё, чего она не касается. Для новой версии без уточнения переформулируй текст, сохраняя смысл. Сохрани факты, имена, адреса, ссылки и контакты. Не придумывай сведения и результаты. Верни только готовый текст поста в поле text.';
  const result = {};
  let changed = false;
  for (const channel of selectedChannels) {
    const draft = drafts[channel];
    const input = {platform:channels[channel],title,brief,project:profile,...(material && {sourceMaterial:material}),
      draft, instruction:note || 'Напиши новую версию, сохранив смысл.'};
    for (let attempt = 0; attempt < 2; attempt++) {
      const feedback = attempt ? ' Предыдущая попытка повторила исходник. Проверь, какие изменения требует задание, и внеси их. Сохрани текст без изменений только если запрошенная точечная правка к нему неприменима.' : '';
      const response = await ask(system + feedback,input,schema,3000);
      const text = typeof response?.text === 'string' ? response.text.trim() : '';
      if (!text || text.length > 10000) throw new Error('Модель вернула неподходящий текст. Повторите генерацию.');
      result[channel] = text;
      if (text.normalize().replaceAll('\r\n','\n') !== draft.trim().normalize().replaceAll('\r\n','\n')) {
        changed = true;
        break;
      }
    }
  }
  if (!changed) throw new Error('Модель дважды вернула исходный текст. Уточните, что изменить, и повторите генерацию.');
  return result;
}

export async function writePosts(project, brief, posts, selectedChannels) {
  const separate = provider === 'ollama' && selectedChannels.length > 1;
  const versions = separate ? posts.map(() => ({})) : await requestPosts(project, brief, posts, selectedChannels);
  for (const [index, channel] of selectedChannels.entries()) {
    if (separate) {
      const drafts = await requestPosts(project, brief, posts, [channel]);
      drafts.forEach((post, i) => { versions[i][channel] = post[channel]; });
    }
    for (const [i, current] of versions.entries()) {
      const previous = selectedChannels.slice(0,index).map(key => current[key]);
      for (let attempt = 0; previous.some(text => nearlySamePost(text, current[channel])); attempt++) {
        if (attempt === 2) throw new Error('Модель повторила текст другой площадки. Повторите генерацию.');
        const rejectedOpening = current[channel].slice(0,100);
        const [newDraft] = await requestPosts(project, brief, [posts[i]], [channel], rejectedOpening);
        current[channel] = newDraft[channel];
      }
    }
  }
  return versions;
}

async function requestPosts(project, brief, posts, selectedChannels, rejectedOpening) {
  const { material, ...profile } = project;
  if (selectedChannels.includes('article')) {
    const result = await ask(
      'Напиши самостоятельную статью на русском для сайта по теме и заданию редактора. Заголовок уже хранится отдельно. Начни с прямого ответа читателю, затем раскрой тему в нескольких разделах с подзаголовками на отдельных строках и практическими деталями. Используй сведения проекта и материала. Не выдумывай показатели, адреса, гарантии или источники. Если объём не задан, ориентируйся на 2500–4000 знаков. Верни статью обычным текстом в поле article.',
      { project: profile, brief, topic: posts[0].title, ...(material && { sourceMaterial: material }) },
      { type: 'object', additionalProperties: false, required: ['article'], properties: { article: { type: 'string' } } }, 4200);
    if (posts.length !== 1 || typeof result?.article !== 'string' || !result.article.trim() || result.article.length > 10000)
      throw new Error('Модель вернула неполную или слишком длинную статью. Уточните объём и повторите генерацию.');
    return [{article: result.article.trim()}];
  }
  const focus = material ? ' Пиши только о детали исходного кейса, которая раскрывает указанную тему. Не пересказывай весь кейс в каждом посте. Бери данные из sourceMaterial, сохраняй смысл терминов, единицы чисел и период наблюдения. Не приписывай студии услуги или результаты клиента.' : '';
  const variation = rejectedOpening ? ' Предыдущий вариант совпал с другим постом. Напиши заново: выбери другое начало и способ раскрыть эту тему. В rejectedOpening указано начало, которое нужно заменить.' : '';
  const result = await ask(
    'Ты редактор русскоязычных соцсетей. Напиши текст для каждой темы в переданном порядке, отдельно для выбранных площадок. Для Telegram пиши живо и компактно (до 800 знаков), для ВКонтакте допускается более подробная подача (до 1300 знаков). Для Instagram напиши подпись к изображению до 1500 знаков, разбей на короткие абзацы и обойдись без ссылок и россыпи хэштегов. Для Дзена напиши самостоятельную заметку с практической деталью до 800 знаков. Пиши по текущей теме. Заголовок хранится отдельно. Выбирай начало, структуру и окончание по содержанию. Пиши по-русски естественно и конкретно. Учитывай аудиторию, стиль, задачу и факты проекта. Если передан материал, соблюдай точный смысл фактов и чисел из него. Используй ссылку только там, где она помогает читателю, и не придумывай факты, цены, гарантии, отзывы или результаты. Верни только тексты, по одной записи на тему. Не добавляй хештеги, эмодзи и призывы к действию без указания в задании.' + focus + variation,
    { ...(material ? { sourceMaterial:material } : {}), project:profile, brief, platforms:selectedChannels.map(channel => channels[channel]), ...(rejectedOpening ? {rejectedOpening} : {}), topics:posts.map(post => post.title) },
    {
      type: 'object', additionalProperties: false, required: ['posts'], properties: {
        posts: { type: 'array', ...(provider === 'ollama' ? { minItems: posts.length, maxItems: posts.length } : {}), items: {
          type: 'object', additionalProperties: false, required: selectedChannels,
          properties: Object.fromEntries(selectedChannels.map((channel) => [channel, provider === 'ollama' ? { type: 'string', minLength: 1 } : { type: 'string' }])),
        } },
      },
    },
    (provider === 'groq' ? 350 + posts.length * 1100 : posts.length * 1800) +
      selectedChannels.filter((channel) => channel === 'instagram' || channel === 'dzen').length * posts.length * 700,
  );
  if (!Array.isArray(result?.posts) || result.posts.length !== posts.length || result.posts.some((post) => selectedChannels.some((channel) => typeof post?.[channel] !== 'string' || !post[channel].trim()))) {
    throw new Error('Модель пропустила один из текстов. Повторите генерацию.');
  }
  return result.posts;
}
