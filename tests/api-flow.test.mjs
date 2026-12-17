// Жизненный цикл с Z.AI (подменный сервер) и настоящим SSH (тестовый сервер):
// сбой генерации не публикуется; демо не уходит на сайт по SSH; с разрешением — уходит.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSshServer } from './helpers/ssh-server.mjs';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 15_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('Не дождались результата');
    await wait(100);
  }
}

async function startApp(env) {
  const dataDir = mkdtempSync(join(tmpdir(), 'seo-flow-'));
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port; // свободный порт
  await new Promise((resolve) => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['app/server.mjs'], {
    cwd: join(import.meta.dirname, '..'), stdio: 'ignore',
    env: { ...process.env, IRINOCHI_DATA_DIR: dataDir, IRINOCHI_PORT: String(port), IRINOCHI_AI_PROVIDER: 'none', SEO_SCHEDULER: '0', SEO_URL_CHECK: '0', SEO_ALLOW_NO_IMAGES: '1', SEO_DEMO: '', ZAI_API_KEY: '',
      SEO_ALLOW_DEMO_PUBLISH: '', SEO_PUBLISH_DRY_RUN: '', IRINOCHI_SOCIAL_KEY: '', ...env },
  });
  const call = async (method, path, body) => {
    const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: (response.headers.get('content-type') || '').includes('json') ? await response.json() : await response.text() };
  };
  await until(() => fetch(base + '/api/state').then((r) => r.ok).catch(() => false));
  const pid = (await call('GET', '/api/state')).data.projects[0].id;
  return { call, pid, dataDir, stop: () => { child.kill(); rmSync(dataDir, { recursive: true, force: true }); } };
}

async function prepare(app, ssh, webRoot, extra = {}) {
  const { call, pid } = app;
  await call('PUT', `/api/seo/projects/${pid}/site`, { domain: 'ampseo.ru', webRoot, cms: 'static' });
  await call('PUT', `/api/seo/projects/${pid}/target`, { type: 'static-dir', settings: { dir: '/blog/' } });
  for (const [kind, body] of Object.entries(extra)) await call('PUT', `/api/seo/projects/${pid}/connections/${kind}`, body);
  await call('PUT', `/api/seo/projects/${pid}/connections/ssh`, { settings: { host: '127.0.0.1', port: String(ssh.port), username: 'deploy', authType: 'key' }, secret: ssh.privateKey });
  await call('POST', `/api/seo/projects/${pid}/analysis`);
  await until(async () => (await call('GET', `/api/seo/projects/${pid}/analysis`)).data?.status === 'ready', 60_000);
}

let ssh;
let zai;
let zaiMode = 'ok';
const home = mkdtempSync(join(tmpdir(), 'seo-flow-home-'));
test.before(async () => {
  ssh = await startSshServer({ home });
  zai = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (zaiMode !== 'ok') { res.writeHead(500); return res.end('{}'); }
      const content = JSON.stringify({ title: 'Статья от GLM', slug: 'statya-ot-glm', metaTitle: 'М', metaDescription: 'Д', lead: 'Лид',
        html: '<h2>Раздел</h2><p>' + 'Полезный текст статьи. '.repeat(40) + '<a href="https://evil.example/">чужая ссылка</a></p>', keywords: [], links: [] });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
    });
  });
  await new Promise((resolve) => zai.listen(0, '127.0.0.1', resolve));
});
test.after(() => { ssh?.close(); zai?.close(); });

test('сбой генерации не делает статью публикуемой; анализ на демо-данных не уходит по SSH', async () => {
  const webRoot = mkdtempSync(join(tmpdir(), 'seo-flow-site-'));
  const app = await startApp({ ZAI_API_KEY: 'test-key', ZAI_BASE_URL: `http://127.0.0.1:${zai.address().port}`, SEO_IMAGE_PROVIDER: 'none' });
  try {
    const { call, pid } = app;
    // GSC настроен, но недоступен (сети нет) → демо-замена с failed; Метрика, Вебмастер, Топвизор, Вордстат не подключены → off
    await prepare(app, ssh, webRoot, { gsc: { settings: { siteUrl: 'sc-domain:ampseo.ru' }, secret: 'fake-token' } });
    assert.equal((await call('GET', `/api/seo/projects/${pid}`)).data.generator, 'zai');
    const summary = (await call('GET', `/api/seo/projects/${pid}/analysis`)).data.summary;
    assert.equal(summary.sources.gsc, 'demo');
    assert.ok(summary.failed.includes('gsc'));
    for (const name of ['metrika', 'webmaster', 'topvisor', 'wordstat']) assert.equal(summary.sources[name], 'off', name);

    zaiMode = 'ok';
    let res = await call('POST', `/api/seo/projects/${pid}/plan`, { count: 1 });
    const id = res.data[0].id;
    let article = await until(async () => { const r = (await call('GET', `/api/seo/articles/${id}`)).data; return r.status === 'review' && r; });
    assert.equal(article.generator, 'zai');
    assert.doesNotMatch(article.html, /evil\.example/, 'внешняя ссылка модели удалена');

    // Перегенерация падает → failed/generate, старый html есть, но публиковать нельзя
    zaiMode = 'fail';
    await call('POST', `/api/seo/articles/${id}/regenerate`, { target: 'text' });
    article = await until(async () => { const r = (await call('GET', `/api/seo/articles/${id}`)).data; return r.status === 'failed' && r; });
    assert.equal(article.failedPhase, 'generate');
    assert.ok(article.html.length > 0);
    res = await call('POST', `/api/seo/articles/${id}/approve`, { when: 'now' });
    assert.equal(res.status, 409);
    assert.match(res.data.error, /повторите генерацию/);
    assert.equal((await call('GET', `/api/seo/projects/${pid}`)).data.counts.failedGenerate, 1);

    // Уточнение «для всех» касается статей очереди, включая сбой генерации
    zaiMode = 'ok';
    res = await call('POST', `/api/seo/projects/${pid}/refine`, { target: 'text', note: 'Короче' });
    assert.equal(res.data.count, 1);
    article = await until(async () => { const r = (await call('GET', `/api/seo/articles/${id}`)).data; return r.status === 'review' && r; });
    assert.equal(article.failedPhase, null);

    // Анализ на демо-данных: цель публикации — тестовая, с причиной
    res = await call('GET', `/api/seo/projects/${pid}/publish-target?articleId=${id}`);
    assert.equal(res.data.mode, 'dry-run');
    assert.equal(res.data.host, '127.0.0.1');
    assert.match(res.data.blocked, /демо-данных/);
    await call('POST', `/api/seo/articles/${id}/approve`, { when: 'now' });
    article = await until(async () => { const r = (await call('GET', `/api/seo/articles/${id}`)).data; return r.status === 'published' && r; });
    assert.equal(article.publishMode, 'dry-run');
    assert.match(article.publishNote, /демо-данных/);
    assert.deepEqual(readdirSync(webRoot), [], 'на «сайт» по SSH ничего не ушло');
    const status = (await call('GET', `/api/seo/projects/${pid}`)).data.scheduler;
    assert.equal(status.enabled, false);
  } finally { app.stop(); }
});

test('демо-генератор не публикует по SSH; с SEO_ALLOW_DEMO_PUBLISH=1 — публикует', async () => {
  for (const allow of ['', '1']) {
    const webRoot = mkdtempSync(join(tmpdir(), 'seo-flow-site-'));
    const app = await startApp({ SEO_DEMO: '1', SEO_ALLOW_DEMO_PUBLISH: allow });
    try {
      const { call, pid } = app;
      await prepare(app, ssh, webRoot);
      const id = (await call('POST', `/api/seo/projects/${pid}/plan`, { count: 1 })).data[0].id;
      const ready = await until(async () => { const r = (await call('GET', `/api/seo/articles/${id}`)).data; return r.status === 'review' && r; });
      assert.equal(ready.generator, 'demo');
      const targetInfo = (await call('GET', `/api/seo/projects/${pid}/publish-target?articleId=${id}`)).data;
      assert.equal(targetInfo.mode, allow ? 'ssh' : 'dry-run');
      await call('POST', `/api/seo/articles/${id}/approve`, { when: 'now' });
      const article = await until(async () => { const r = (await call('GET', `/api/seo/articles/${id}`)).data; return ['published', 'failed'].includes(r.status) && r; }, 30_000);
      assert.equal(article.status, 'published', article.error);
      if (allow) {
        assert.equal(article.publishMode, 'ssh');
        assert.ok(existsSync(join(webRoot, 'blog', article.slug, 'index.html')));
      } else {
        assert.equal(article.publishMode, 'dry-run');
        assert.match(article.publishNote, /демо-генератором/);
        assert.deepEqual(readdirSync(webRoot), []);
      }
    } finally { app.stop(); }
  }
});
