// Защита краулера от SSRF: только публичные адреса, проверка IP при каждом соединении
// (через lookup — защищает и от DNS-rebinding), редиректы вручную с проверкой каждого шага.
import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { SourceError } from './util.mjs';

function v4Private(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}

export function privateAddress(ip) {
  const value = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  const kind = isIP(value);
  if (kind === 4) return v4Private(value);
  if (kind !== 6) return true;
  const mapped = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value) || /^::(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped) return v4Private(mapped[1]);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(value)) {
    const [hi, lo] = value.split(':').slice(-2).map((part) => parseInt(part, 16));
    return v4Private(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return value === '::' || value === '::1' || /^f[cd]/.test(value) || /^fe[89ab]/.test(value) || /^ff/.test(value) || value.startsWith('64:ff9b:') || value.startsWith('2001:db8:');
}

// Хост для анализа: доменное имя (не IP-литерал, не localhost и не служебные зоны).
export function publicHostname(host) {
  const value = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!value || isIP(value.replace(/^\[|\]$/g, ''))) return false;
  const labels = value.split('.');
  // 127.0.0.01, 0x7f.1, 2130706433 и т.п. браузеры и fetch понимают как IP — отклоняем, как и числовую зону.
  if (labels.every((label) => /^(0x[0-9a-f]*|\d+)$/i.test(label)) || /^\d+$/.test(labels.at(-1))) return false;
  if (/(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|arpa)$/.test(value)) return false;
  return /^[a-z0-9а-яё-]+(\.[a-z0-9а-яё-]+)+$/i.test(value);
}

export function guardedLookup(hostname, options, callback) {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options.family || 4 }];
    if (!list.length || list.some((item) => privateAddress(item.address))) {
      return callback(Object.assign(new Error('Адрес сайта указывает во внутреннюю сеть.'), { code: 'EPRIVATE' }));
    }
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

function once(url, { timeout, limit, headers }) {
  return new Promise((resolve, reject) => {
    const module = url.protocol === 'https:' ? https : http;
    const req = module.request(url, { method: 'GET', headers, lookup: guardedLookup, timeout, agent: false }, (res) => {
      const parts = [];
      let length = 0;
      res.on('data', (part) => {
        length += part.length;
        if (length > limit) { req.destroy(); reject(new SourceError('Ответ сайта слишком большой.')); return; }
        parts.push(part);
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }));
      res.on('error', () => reject(new SourceError('Сайт оборвал соединение.')));
    });
    req.on('timeout', () => { req.destroy(); reject(new SourceError('Сайт не ответил вовремя.')); });
    req.on('error', (error) => reject(new SourceError(error.code === 'EPRIVATE' ? error.message : 'Сайт недоступен из сети сервера.')));
    req.end();
  });
}

// GET с ручными редиректами (до 5): каждый шаг — http(s), стандартный порт, разрешённый хост, публичный IP.
export async function safeGet(address, { timeout = 10_000, limit = 5 * 1024 * 1024, headers = {}, allowHost = () => true } = {}) {
  let url = URL.parse(address);
  for (let hop = 0; hop <= 5; hop += 1) {
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new SourceError('Недопустимый адрес.');
    if (url.port && !['80', '443'].includes(url.port)) throw new SourceError('Обход разрешён только на стандартных портах 80 и 443.');
    if (!publicHostname(url.hostname) || !allowHost(url.hostname)) throw new SourceError('Адрес ведёт на другой или служебный хост.');
    const result = await once(url, { timeout, limit, headers });
    if ([301, 302, 303, 307, 308].includes(result.status) && result.headers.location) {
      url = URL.parse(result.headers.location, url);
      continue;
    }
    return { ok: result.status >= 200 && result.status < 300, status: result.status, url: url.href, type: String(result.headers['content-type'] || ''), text: result.text };
  }
  throw new SourceError('Слишком много перенаправлений.');
}
