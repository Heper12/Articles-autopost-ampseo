import { createHash } from 'node:crypto';

export const demoForced = () => process.env.SEO_DEMO === '1';
export const nowIso = () => new Date().toISOString();

export class SourceError extends Error {}

// Сетевой запрос с таймаутом и понятной ошибкой. Тело ответа ограничено (по умолчанию 5 МБ).
export async function request(url, { timeout = 15_000, limit = 5 * 1024 * 1024, http = fetch, ...options } = {}) {
  let response;
  try {
    response = await http(url, { redirect: 'follow', ...options, signal: AbortSignal.timeout(timeout) });
  } catch (error) {
    throw new SourceError(error?.name === 'TimeoutError' ? 'Сервис не ответил вовремя.' : 'Сервис недоступен из сети сервера.');
  }
  const parts = [];
  let length = 0;
  if (response.body) {
    for await (const part of response.body) {
      length += part.length;
      if (length > limit) throw new SourceError('Ответ сервиса слишком большой.');
      parts.push(part);
    }
  }
  const text = Buffer.concat(parts).toString('utf8');
  return { ok: response.ok, status: response.status, url: response.url || url, type: response.headers.get('content-type') || '', text };
}

export async function requestJson(url, options = {}) {
  const result = await request(url, options);
  let data = null;
  try { data = JSON.parse(result.text); } catch {}
  if (!result.ok) {
    const reason = data?.error?.message || data?.message || data?.errors?.[0]?.string || data?.error_message || '';
    const auth = [401, 403].includes(result.status) ? 'Доступ отклонён: проверьте токен и права. ' : '';
    throw new SourceError(`${auth}Ответ HTTP ${result.status}${reason ? ': ' + String(reason).slice(0, 200) : ''}`);
  }
  if (data === null) throw new SourceError('Сервис вернул не JSON.');
  return data;
}

// Детерминированный генератор по строке (для демо-данных).
export function rng(seed) {
  let h = createHash('sha256').update(String(seed)).digest().readUInt32LE(0) || 1;
  return () => {
    h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0;
    return h / 4294967296;
  };
}

export const hostOf = (domain) => String(domain || '').trim().toLowerCase()
  .replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');

export function originOf(domain) {
  const host = hostOf(domain);
  return host ? `https://${host}` : '';
}

const stop = new Set(('и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему ' +
  'теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы ' +
  'тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее ' +
  'сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя ' +
  'впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между это the a of for and to in').split(' '));

const endings = ['ениями','ениях','ением','иями','ями','ами','ией','ого','его','ому','ему','ыми','ими','ость','ости','ение','ения','ений','ению','ании',
  'ание','ания','аний','ться','ется','ются','ует','уют','ать','ять','ить','еть','ешь','ете','ях','ах','ов','ев','ей','ой','ий','ый','ая','яя','ое','ее',
  'ые','ие','ую','юю','ых','их','ом','ем','ам','ям','ия','ию','ья','ью','ть','ы','и','а','я','о','е','у','ю','ь','й'].sort((x, y) => y.length - x.length);

// Лёгкий стеммер: отрезает типичные окончания, оставляет основу ≥ 4 символов.
export function stem(word) {
  let w = word.toLowerCase().replace(/ё/g, 'е');
  if (!/[а-я]/.test(w)) return w;
  for (const end of endings) {
    if (w.length - end.length >= 4 && w.endsWith(end)) { w = w.slice(0, -end.length); break; }
  }
  return w;
}

export const words = (text) => String(text || '').toLowerCase().replace(/ё/g, 'е').match(/[a-zа-я0-9]+/g) || [];
export const stems = (text) => [...new Set(words(text).filter((w) => w.length > 1 && !stop.has(w)).map(stem))];

export const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export const capitalize = (text) => text ? text[0].toUpperCase() + text.slice(1) : text;
export const parse = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };

const translit = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',
  х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya' };
export function slugify(text) {
  return String(text || '').toLowerCase().split('').map((c) => translit[c] ?? c).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '') || 'statya';
}

export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const shellQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

export function isoDate(daysAgo = 0) {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
}
