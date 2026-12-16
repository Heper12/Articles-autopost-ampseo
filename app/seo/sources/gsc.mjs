// Google Search Console — searchanalytics.query (только чтение).
import { createSign } from 'node:crypto';
import { isoDate, requestJson, SourceError } from '../util.mjs';

const scope = 'https://www.googleapis.com/auth/webmasters.readonly';

// Секрет: access-токен, JSON {client_id, client_secret, refresh_token} или JSON сервис-аккаунта.
export async function googleToken(secret, http) {
  let data = null;
  try { data = JSON.parse(secret); } catch {}
  if (!data) return secret.trim();
  const tokenUrl = 'https://oauth2.googleapis.com/token';
  let body;
  if (data.type === 'service_account' && data.private_key && data.client_email) {
    const now = Math.floor(Date.now() / 1000);
    const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: data.client_email, scope, aud: tokenUrl, iat: now, exp: now + 3600 })}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(data.private_key).toString('base64url');
    body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` });
  } else if (data.refresh_token && data.client_id && data.client_secret) {
    body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: data.refresh_token, client_id: data.client_id, client_secret: data.client_secret });
  } else if (data.access_token) {
    return data.access_token;
  } else {
    throw new SourceError('Не удалось распознать доступ Google: нужен токен, refresh-токен или JSON сервис-аккаунта.');
  }
  const result = await requestJson(tokenUrl, { method: 'POST', body, timeout: 15_000, http });
  if (!result.access_token) throw new SourceError('Google не выдал токен доступа.');
  return result.access_token;
}

async function query(settings, secret, body, http) {
  const siteUrl = String(settings.siteUrl || '').trim();
  if (!siteUrl) throw new SourceError('Укажите ресурс Search Console (например, sc-domain:example.ru).');
  const token = await googleToken(secret, http);
  return requestJson(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
    method: 'POST', timeout: 25_000, http,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function gscReal({ settings, secret }, { http } = {}) {
  const data = await query(settings, secret, { startDate: isoDate(31), endDate: isoDate(3), dimensions: ['query', 'page'], rowLimit: 25000 }, http);
  return {
    source: 'real',
    rows: (data.rows || []).map((row) => ({ q: row.keys[0], url: row.keys[1], clicks: row.clicks, impressions: row.impressions, position: Math.round(row.position * 10) / 10 })),
  };
}

export async function gscCheck({ settings, secret }, { http } = {}) {
  await query(settings, secret, { startDate: isoDate(10), endDate: isoDate(3), rowLimit: 1 }, http);
  return 'Ресурс Search Console доступен.';
}
