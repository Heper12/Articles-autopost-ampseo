import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = mkdtempSync(join(tmpdir(), 'seo-api-'));
const port = 4500 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
let server;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(method, path, body) {
  const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const type = response.headers.get('content-type') || '';
  return { status: response.status, type, headers: response.headers, data: type.includes('json') ? await response.json() : await response.text() };
}
async function until(check, timeout = 10_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('Не дождались результата');
    await wait(100);
  }
}

test.before(async () => {
  server = spawn(process.execPath, ['app/server.mjs'], {
    cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, IRINOCHI_DATA_DIR: dataDir, IRINOCHI_PORT: String(port), IRINOCHI_AI_PROVIDER: 'none', SEO_DEMO: '1', SEO_SCHEDULER: '0', SEO_ALLOW_NO_IMAGES: '1',
      ZAI_API_KEY: '', IRINOCHI_SOCIAL_KEY: '', SEO_PUBLISH_DRY_RUN: '' },
  });
  await until(() => fetch(base + '/api/state').then((r) => r.ok).catch(() => false));
});
test.after(() => { server?.kill(); rmSync(dataDir, { recursive: true, force: true }); });

test('полный сценарий: сайт → доступы → анализ → кластеры → план → статья → уточнения → утверждение → тестовая публикация', async () => {
  const { data: state } = await call('GET', '/api/state');
  const pid = state.projects[0].id;

  let res = await call('GET', `/api/seo/projects/${pid}`);
  assert.equal(res.status, 200);
  assert.equal(res.data.demo, true);
  assert.equal(res.data.generator, 'demo');
  assert.equal(res.data.site.domain, 'ampseo.ru');
  assert.equal(res.data.connections.length, 6);
  assert.equal(res.data.site.enabled, false, 'новый сайт — автопостинг выключен');
  assert.equal(res.data.scheduler.enabled, false);
  assert.match(res.data.scheduler.reason, /выключен/);
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/site`, { domain: '127.0.0.01' })).status, 400);
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/site`, { domain: '169.254.169.254' })).status, 400);
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/site`, { webRoot: '/var/www/$(id)' })).status, 400);
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/site`, { perWeek: 15 })).status, 400);

  res = await call('PUT', `/api/seo/projects/${pid}/site`, { domain: 'https://www.AmpSEO.ru/', articlesPath: 'blog', cms: 'static', mode: 'review', perWeek: 2, publishDays: [2, 4], publishTime: '09:30' });
  assert.equal(res.status, 200);
  assert.equal(res.data.domain, 'ampseo.ru');
  assert.equal(res.data.articlesPath, '/blog/');
  assert.equal(res.data.nextSlots.length, 3);
  res = await call('PUT', `/api/seo/projects/${pid}/site`, { guidelines: 'Всегда на «вы».' });
  assert.equal(res.data.guidelines, 'Всегда на «вы».');
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/site`, { publishTime: '25:00' })).status, 400);
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/site`, { webRoot: 'relative' })).status, 400);

  // Секрет хранится зашифрованным и наружу не отдаётся
  res = await call('PUT', `/api/seo/projects/${pid}/connections/metrika`, { settings: { counterId: '123456', extra: 'нет' }, secret: 'очень-секретный-токен' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.settings, { counterId: '123456' });
  assert.equal(res.data.hasSecret, true);
  assert.ok(!JSON.stringify(res.data).includes('очень-секретный'));
  res = await call('POST', `/api/seo/projects/${pid}/connections/metrika/check`);
  assert.equal(res.data.status, 'unchecked');
  assert.match(res.data.note, /Демо/);
  res = await call('PUT', `/api/seo/projects/${pid}/connections/metrika`, { settings: { counterId: '654321' } });
  assert.equal(res.data.hasSecret, true, 'без нового секрета сохраняется старый');
  const db = new DatabaseSync(join(dataDir, 'content.sqlite'));
  const stored = db.prepare("SELECT secret FROM seo_connections WHERE kind = 'metrika'").get();
  assert.ok(!Buffer.from(stored.secret).toString('utf8').includes('очень-секретный'));
  assert.ok(existsSync(join(dataDir, 'seo.key')));
  assert.ok(!JSON.stringify((await call('GET', `/api/seo/projects/${pid}`)).data).includes('очень-секретный'));
  assert.equal((await call('PUT', `/api/seo/projects/${pid}/connections/unknown`, { settings: {} })).status, 404);
  assert.equal((await call('POST', `/api/seo/projects/${pid}/ssh/exec`, { command: 'ls' })).status, 400);

  // Анализ
  assert.equal((await call('POST', `/api/seo/projects/${pid}/plan`, {})).status, 409);
  res = await call('POST', `/api/seo/projects/${pid}/analysis`);
  assert.equal(res.status, 202);
  const analysis = await until(async () => { const r = await call('GET', `/api/seo/projects/${pid}/analysis`); return r.data?.status === 'ready' && r.data; });
  assert.equal(analysis.source, 'demo');
  assert.equal(analysis.summary.sources.metrika, 'demo');
  assert.ok(analysis.summary.clusters > 5);

  const clusters = (await call('GET', `/api/seo/projects/${pid}/clusters?status=need_article`)).data;
  assert.ok(clusters.length > 0 && clusters.every((item) => item.status === 'need_article'));
  const pages = (await call('GET', `/api/seo/projects/${pid}/pages`)).data;
  assert.ok(pages.length > 10);
  const links = (await call('GET', `/api/seo/projects/${pid}/links?url=${encodeURIComponent(pages[0].url)}`)).data;
  assert.ok(links.length > 0 && 'anchor' in links[0]);

  // План
  res = await call('POST', `/api/seo/projects/${pid}/plan`, { clusterIds: [clusters[0].id] });
  assert.equal(res.status, 202);
  assert.equal(res.data[0].status, 'generating');
  const id = res.data[0].id;
  let article = await until(async () => { const r = await call('GET', `/api/seo/articles/${id}`); return r.data.status === 'review' && r.data; });
  assert.equal(article.generator, 'demo');
  assert.ok(article.html.includes('<h2>'));
  assert.equal(article.cluster.status, 'in_review');
  assert.equal(article.images.length, 2);
  assert.equal((await call('POST', `/api/seo/projects/${pid}/plan`, { clusterIds: [clusters[0].id] })).status, 409);
  const list = (await call('GET', `/api/seo/projects/${pid}/articles?status=review`)).data;
  assert.ok(list.some((item) => item.id === id) && list.every((item) => item.html === undefined));

  const image = await call('GET', article.images[0].url);
  assert.equal(image.type, 'image/svg+xml');
  assert.match(image.headers.get('content-security-policy'), /sandbox/);
  const preview = await call('GET', article.previewUrl);
  assert.match(preview.data, /<h1>/);
  assert.match(preview.headers.get('content-security-policy'), /sandbox/);

  // Ручная правка с санитизацией
  res = await call('PUT', `/api/seo/articles/${id}`, { html: article.html + '<script>alert(1)</script><p onclick="x">ок</p>', metaTitle: 'Новый мета-заголовок' });
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.data.html, /script|onclick/);
  assert.equal(res.data.metaTitle, 'Новый мета-заголовок');

  // Перегенерация и уточнение для всех
  res = await call('POST', `/api/seo/articles/${id}/regenerate`, { target: 'text', note: 'Добавь таблицу сравнения' });
  assert.equal(res.status, 202);
  assert.equal(res.data.status, 'generating');
  article = await until(async () => { const r = await call('GET', `/api/seo/articles/${id}`); return r.data.status === 'review' && r.data; });
  assert.equal(article.revision, 2);
  assert.match(article.html, /<table>/);
  assert.equal(article.refinements[0].note, 'Добавь таблицу сравнения');
  res = await call('POST', `/api/seo/projects/${pid}/refine`, { target: 'images', note: 'Светлее', remember: true });
  assert.equal(res.data.count, 1);
  article = await until(async () => { const r = await call('GET', `/api/seo/articles/${id}`); return r.data.status === 'review' && r.data.revision === 3 && r.data; });
  assert.match(article.html, /<table>/, 'уточнение картинок не трогает текст');
  assert.equal(article.refinements[0].note, 'Светлее');
  assert.equal(article.refinements[0].articleId, id, 'уточнение «для всех» записано каждой статье очереди');
  assert.match((await call('GET', `/api/seo/projects/${pid}`)).data.site.guidelines, /Всегда на «вы»\.\nСветлее/);

  // Ручная правка заголовка перерисовывает SVG-обложки
  const oldCover = article.images.find((item) => item.role === 'cover').id;
  res = await call('PUT', `/api/seo/articles/${id}`, { title: 'Совсем новый заголовок' });
  assert.notEqual(res.data.images.find((item) => item.role === 'cover').id, oldCover);
  assert.equal(res.data.imagesStale, false);
  assert.match((await call('GET', res.data.images[0].url)).data, /Совсем новый заголовок/);

  res = await call('GET', `/api/seo/projects/${pid}/publish-target?articleId=${id}`);
  assert.equal(res.data.mode, 'dry-run');
  assert.match(res.data.reason, /Цель публикации не настроена/);

  // Утверждение в слот и сразу
  res = await call('POST', `/api/seo/articles/${id}/approve`, { when: 'slot' });
  assert.equal(res.data.status, 'approved');
  assert.match(res.data.scheduledAt, /^\d{4}-\d{2}-\d{2}T09:30$/);
  res = await call('POST', `/api/seo/articles/${id}/regenerate`, { target: 'images' });
  await until(async () => (await call('GET', `/api/seo/articles/${id}`)).data.status === 'review');
  res = await call('POST', `/api/seo/articles/${id}/approve`, { when: 'now' });
  assert.ok(['publishing', 'published'].includes(res.data.status));
  article = await until(async () => { const r = await call('GET', `/api/seo/articles/${id}`); return r.data.status === 'published' && r.data; });
  assert.equal(article.publishMode, 'dry-run');
  assert.equal(article.previewUrl, `/api/seo/articles/${id}/published-preview`);
  const local = await call('GET', article.previewUrl);
  assert.equal(local.status, 200);
  assert.match(local.data, /src="\/api\/seo\/images\//);
  assert.match(local.headers.get('content-security-policy'), /sandbox/);
  assert.equal(article.publishedUrl, `https://ampseo.ru/blog/${article.slug}/`);
  assert.equal(article.cluster.status, 'planned', 'тестовая публикация тему не закрывает');
  assert.ok(existsSync(join(dataDir, 'published', pid, article.slug, 'index.html')));
  assert.ok(readFileSync(join(dataDir, 'published', pid, article.slug, 'index.html'), 'utf8').includes(article.title.replace(/&/g, '&amp;')));
  res = await call('GET', `/api/seo/projects/${pid}`);
  assert.equal(res.data.counts.published, 1);

  // Отклонение: тема больше не предлагается автоматически; returnCluster — вернуть; restore — вернуть вручную
  res = await call('POST', `/api/seo/projects/${pid}/plan`, { count: 1 });
  const second = res.data[0].id;
  await until(async () => (await call('GET', `/api/seo/articles/${second}`)).data.status === 'review');
  res = await call('POST', `/api/seo/articles/${second}/reject`);
  assert.equal(res.data.status, 'rejected');
  const rejectedCluster = res.data.cluster;
  assert.equal(rejectedCluster.status, 'rejected');
  res = await call('POST', `/api/seo/projects/${pid}/plan`, { count: 10 });
  assert.ok(res.data.every((item) => item.clusterId !== rejectedCluster.id), 'отклонённая тема не берётся в план');
  for (const item of res.data) await until(async () => (await call('GET', `/api/seo/articles/${item.id}`)).data.status === 'review');
  const third = res.data[0].id;
  const fourth = (await call('GET', `/api/seo/projects/${pid}/articles?status=review`)).data.find((item) => item.id !== third).id;
  const empty = await fetch(`${base}/api/seo/articles/${fourth}/reject`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  assert.equal(empty.status, 200, 'reject с пустым телом и JSON-заголовком');
  res = await call('POST', `/api/seo/articles/${third}/reject`, { returnCluster: true });
  assert.equal(res.data.cluster.status, 'need_article');

  // Повторный анализ сохраняет статусы кластеров со статьями
  await call('POST', `/api/seo/projects/${pid}/analysis`);
  await until(async () => { const r = await call('GET', `/api/seo/projects/${pid}/analysis`); return r.data?.status === 'ready' && r.data.id !== analysis.id; });
  const planned = (await call('GET', `/api/seo/projects/${pid}/clusters?status=planned`)).data;
  assert.ok(planned.some((item) => item.name === article.clusterName), 'после нового анализа тема с тестовой публикацией — planned');
  assert.equal((await call('GET', `/api/seo/projects/${pid}/clusters?status=published`)).data.length, 0);
  const stillRejected = (await call('GET', `/api/seo/projects/${pid}/clusters?status=rejected`)).data;
  assert.ok(stillRejected.some((item) => item.name === rejectedCluster.name), 'после нового анализа тема остаётся отклонённой');
  res = await call('POST', `/api/seo/projects/${pid}/clusters/${stillRejected[0].id}/restore`);
  assert.ok(['need_article', 'strengthen', 'covered'].includes(res.data.status));
  db.close();
});

test('ошибки и доступ: несуществующие записи, клиентский портал', async () => {
  assert.equal((await call('GET', '/api/seo/projects/nope')).status, 404);
  assert.equal((await call('GET', '/api/seo/articles/nope')).status, 404);
  assert.equal((await call('GET', '/api/seo/images/nope')).status, 404);
  assert.equal((await call('GET', '/client/api/seo/projects/nope')).status, 401);
  assert.equal((await call('GET', '/seo.js')).status === 200 || (await call('GET', '/seo.js')).status === 404, true);
});
