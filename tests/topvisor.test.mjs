import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { topvisorCheck, topvisorReal } from '../app/seo/sources/topvisor.mjs';
import { metrikaReal } from '../app/seo/sources/metrika.mjs';

const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : path.endsWith('.mjs') ? [path] : [];
});

test('в коде нет вызовов платной проверки позиций Топвизора', () => {
  const root = join(import.meta.dirname, '..', 'app');
  for (const path of [...files(join(root, 'seo')), join(root, 'server.mjs')]) {
    const code = readFileSync(path, 'utf8');
    assert.doesNotMatch(code, /checker/i, path);
    assert.doesNotMatch(code, /edit\/positions/i, path);
    assert.doesNotMatch(code, /positions_2\/(?!history)/i, path);
  }
});

test('Топвизор: только get-методы чтения, история позиций разбирается', async () => {
  const calls = [];
  const http = async (url, options) => {
    calls.push(url);
    if (url.endsWith('get/projects_2/projects')) return Response.json({ result: [{ id: 5, searchers: [{ regions: [{ index: 3 }] }] }] });
    const today = new Date().toISOString().slice(0, 10);
    return Response.json({ result: { headers: { dates: [today] }, keywords: [{ name: 'септик', positionsData: { [`${today}:5:3`]: { position: '7', relevant_url: 'https://a.ru/s/' } } }] } });
  };
  const connection = { settings: { userId: '1', projectId: '5' }, secret: 'k' };
  const result = await topvisorReal(connection, { http });
  await topvisorCheck(connection, { http });
  assert.deepEqual(result.positions, [{ q: 'септик', position: 7, url: 'https://a.ru/s/', date: result.date }]);
  assert.equal(result.fresh, true);
  assert.ok(calls.every((url) => /\/v2\/json\/get\/(projects_2\/projects|positions_2\/history)$/.test(url)), calls.join());
});

test('Метрика: только чтение stat API', async () => {
  const calls = [];
  const http = async (url, options) => { calls.push([url, options.method || 'GET', options.headers.Authorization]); return Response.json({ totals: [120], data: [{ dimensions: [{ name: 'https://a.ru/' }], metrics: [80] }] }); };
  const result = await metrikaReal({ settings: { counterId: '12345' }, secret: 't' }, { http });
  assert.equal(result.visits30d, 120);
  assert.equal(calls[0][1], 'GET');
  assert.match(calls[0][0], /^https:\/\/api-metrika\.yandex\.net\/stat\/v1\/data\?/);
  assert.equal(calls[0][2], 'OAuth t');
});

test('Вордстат (Yandex Cloud Search API v2): Api-Key/IAM, folderId, регионы и устройства, числа строками, проверка getRegionsTree', async () => {
  const { wordstatCheck, wordstatReal } = await import('../app/seo/sources/wordstat.mjs');
  const calls = [];
  const http = async (url, options) => {
    calls.push([url, options.headers.Authorization, JSON.parse(options.body)]);
    if (url.endsWith('/getRegionsTree')) return Response.json({ regions: [{ id: '225', label: 'Россия', children: [] }] });
    return Response.json({ totalCount: '1500', results: [{ phrase: 'септик', count: '1200' }, { phrase: 'септик цена', count: '300' }], associations: [{ phrase: 'станция очистки', count: '90' }] });
  };
  const settings = { folderId: 'b1gabcdefghij', regions: '225, 213', devices: 'DEVICE_PHONE' };
  assert.match(await wordstatCheck({ settings, secret: 'AQVN-key' }, { http }), /доступен/);
  assert.deepEqual(calls[0], ['https://searchapi.api.cloud.yandex.net/v2/wordstat/getRegionsTree', 'Api-Key AQVN-key', { folderId: 'b1gabcdefghij' }]);
  const result = await wordstatReal({ settings: { ...settings, keyType: 'iam' }, secret: 't1.iam' }, { http, phrases: ['септик'] });
  assert.deepEqual(calls[1], ['https://searchapi.api.cloud.yandex.net/v2/wordstat/topRequests', 'Bearer t1.iam',
    { folderId: 'b1gabcdefghij', phrase: 'септик', numPhrases: '50', regions: ['225', '213'], devices: ['DEVICE_PHONE'] }]);
  assert.deepEqual(result.demand, [{ q: 'септик', freq: 1200 }, { q: 'септик цена', freq: 300 }, { q: 'станция очистки', freq: 90 }]);
  await assert.rejects(wordstatCheck({ settings: {}, secret: 'k' }, { http }), /folderId/);
  await assert.rejects(wordstatReal({ settings: { folderId: 'b1gabcdefghij', regions: '22a' }, secret: 'k' }, { http, phrases: ['x'] }), /Регионы/);
  for (const path of files(join(import.meta.dirname, '..', 'app'))) assert.doesNotMatch(readFileSync(path, 'utf8'), /api\.wordstat\.yandex\.net/, path);
});

test('Топвизор: выбранные индексы регионов, разбор «дата:проект:регион», список проектов — только get', async () => {
  const { topvisorProjects } = await import('../app/seo/sources/topvisor.mjs');
  const bodies = [];
  const today = new Date().toISOString().slice(0, 10);
  const http = async (url, options) => {
    bodies.push([url.replace('https://api.topvisor.com/v2/json/', ''), JSON.parse(options.body), options.headers]);
    if (url.endsWith('projects_2/projects')) return Response.json({ result: [{ id: 5, name: 'Сайт', site: 'a.ru', searchers: [{ name: 'Яндекс', regions: [{ index: 3, name: 'Москва', key: 213 }, { index: 7, name: 'Екатеринбург', key: 54 }] }] }] });
    return Response.json({ result: { headers: { dates: [today] }, keywords: [{ name: 'септик', positionsData: { [`${today}:5:3`]: { position: '12' }, [`${today}:5:7`]: { position: '4', relevant_url: 'https://a.ru/e/' }, [`${today}:6:7`]: { position: '1' } } }] } });
  };
  const result = await topvisorReal({ settings: { userId: '1', projectId: '5', regionIndexes: '7,99' }, secret: 'k' }, { http });
  const history = bodies.find(([path]) => path === 'get/positions_2/history')[1];
  assert.deepEqual(history.regions_indexes, [7], 'только индексы, которые есть в проекте');
  assert.equal(history.show_headers, true);
  assert.deepEqual(history.positions_fields, ['position', 'relevant_url']);
  assert.deepEqual(result.positions[0], { q: 'септик', position: 4, url: 'https://a.ru/e/', date: today });
  assert.equal(bodies[0][2]['User-Id'], '1');
  assert.equal(bodies[0][2].Authorization, 'bearer k');
  const projects = await topvisorProjects({ settings: { userId: '1' }, secret: 'k' }, { http });
  assert.deepEqual(projects[0].regions.map((region) => [region.index, region.name, region.searcher]), [[3, 'Москва', 'Яндекс'], [7, 'Екатеринбург', 'Яндекс']]);
  assert.ok(bodies.every(([path]) => path.startsWith('get/')), 'только методы чтения');
});
