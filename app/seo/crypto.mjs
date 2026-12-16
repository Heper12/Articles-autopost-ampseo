import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Ключ: IRINOCHI_SOCIAL_KEY (43 символа base64url = 32 байта; иначе — SHA-256 от строки)
// или локальный data/seo.key, который создаётся при первом запуске.
export function loadKey(folder, envKey = process.env.IRINOCHI_SOCIAL_KEY) {
  const value = envKey?.trim();
  if (value) return /^[A-Za-z0-9_-]{43}$/.test(value) ? Buffer.from(value, 'base64url') : createHash('sha256').update(value).digest();
  const file = join(folder, 'seo.key');
  if (existsSync(file)) {
    const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64url');
    if (key.length === 32) return key;
    throw new Error('Файл data/seo.key повреждён: ожидается 32-байтовый ключ.');
  }
  mkdirSync(dirname(file), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(file, key.toString('base64url') + '\n', { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch {}
  return key;
}

// Формат: iv(12) | tag(16) | шифртекст. context (projectId/kind) связывается через AAD —
// секрет одного подключения нельзя подставить в другое.
export function seal(key, context, text) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

export function unseal(key, context, blob) {
  const data = Buffer.from(blob);
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}
