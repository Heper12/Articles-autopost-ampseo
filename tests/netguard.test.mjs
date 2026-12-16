import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { guardedLookup, privateAddress, publicHostname, safeGet } from '../app/seo/netguard.mjs';
import { crawlReal } from '../app/seo/sources/crawler.mjs';

test('SSRF: приватные, loopback, link-local, CGNAT, ULA и IPv4-mapped адреса блокируются', () => {
  for (const ip of ['127.0.0.1', '10.0.0.12', '172.16.5.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '224.0.0.1']) {
    assert.equal(privateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '77.88.55.88', '2a02:6b8::2:242']) assert.equal(privateAddress(ip), false, ip);
});

test('домен сайта: IP-литералы (в т.ч. 127.0.0.01, 0x7f.1, 2130706433), localhost и служебные зоны запрещены', () => {
  for (const host of ['127.0.0.01', '0x7f.1', '2130706433', '169.254.169.254', 'localhost', 'a.local', 'x.internal', '[::1]', '1.2.3.4']) assert.equal(publicHostname(host), false, host);
  for (const host of ['ampseo.ru', 'www.klimat-kom.com', 'сайт.рф']) assert.equal(publicHostname(host), true, host);
});

test('проверка IP при соединении: имя, указывающее на 127.0.0.1, отклоняется', async () => {
  const error = await new Promise((resolve) => guardedLookup('localhost', {}, (e) => resolve(e)));
  assert.equal(error.code, 'EPRIVATE');
});

test('safeGet: нестандартный порт, чужой хост и IP-литерал не запрашиваются', async () => {
  let hits = 0;
  const server = createServer((req, res) => { hits += 1; res.end('ok'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(safeGet(`http://127.0.0.1:${server.address().port}/`), /порт|служебный/);
    await assert.rejects(safeGet('http://127.0.0.1/'), /служебный/);
    await assert.rejects(safeGet('https://other.ru/', { allowHost: (name) => name === 'a.ru' }), /другой/);
    assert.equal(hits, 0);
  } finally { server.close(); }
});

test('краулер: вложенный sitemap чужого хоста и редиректы не обходятся', async () => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    if (url === 'https://a.ru/') return { ok: true, status: 200, type: 'text/html', text: '<title>Главная</title><a href="/x/">x</a><a href="http://127.0.0.1:4310/api/state">внутр</a>' };
    if (url === 'https://a.ru/sitemap.xml') return { ok: true, status: 200, type: 'text/xml', text: '<loc>http://127.0.0.1:4310/sitemap.xml</loc><loc>https://evil.ru/sitemap-2.xml</loc><loc>https://a.ru/y/</loc>' };
    return { ok: true, status: 200, type: 'text/html', text: '<title>Стр</title>' };
  };
  const result = await crawlReal('a.ru', { fetcher });
  assert.ok(asked.every((url) => url.startsWith('https://a.ru/')), asked.join());
  assert.deepEqual(result.pages.map((page) => page.url).sort(), ['https://a.ru/', 'https://a.ru/x/', 'https://a.ru/y/']);
});
