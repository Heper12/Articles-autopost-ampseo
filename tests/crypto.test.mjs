import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadKey, seal, unseal } from '../app/seo/crypto.mjs';

test('AES-256-GCM: шифрование, расшифровка и привязка к контексту', () => {
  const key = loadKey(mkdtempSync(join(tmpdir(), 'seo-key-')), '');
  const blob = seal(key, 'p1/metrika', 'секретный-токен');
  assert.ok(!blob.toString('utf8').includes('секретный'));
  assert.equal(unseal(key, 'p1/metrika', blob), 'секретный-токен');
  assert.throws(() => unseal(key, 'p2/metrika', blob));
  const tampered = Buffer.from(blob); tampered[tampered.length - 1] ^= 1;
  assert.throws(() => unseal(key, 'p1/metrika', tampered));
});

test('ключ: автосоздание data/seo.key и повторная загрузка; IRINOCHI_SOCIAL_KEY приоритетнее', () => {
  const folder = mkdtempSync(join(tmpdir(), 'seo-key-'));
  const first = loadKey(folder, '');
  assert.equal(first.length, 32);
  assert.equal(statSync(join(folder, 'seo.key')).mode & 0o777, 0o600);
  assert.deepEqual(loadKey(folder, ''), first);
  assert.ok(readFileSync(join(folder, 'seo.key'), 'utf8').trim().length === 43);
  const env = Buffer.alloc(32, 7).toString('base64url');
  assert.deepEqual(loadKey(folder, env), Buffer.alloc(32, 7));
  assert.equal(loadKey(folder, 'любая строка').length, 32);
});
