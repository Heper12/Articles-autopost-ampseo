import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { articleUrl, publishArticle, renderPage, sectionPath } from '../app/seo/publish.mjs';

const article = { projectId: 'p1', title: 'Как выбрать септик', slug: 'kak-vybrat-septik', metaTitle: 'Как выбрать септик — Компания', metaDescription: 'Описание "с кавычками"',
  lead: 'Вводный абзац.', html: '<h2>Раздел</h2><p>Текст <a href="/uslugi/">ссылка</a></p>' };
const site = { domain: 'septik-ek.ru', articlesPath: 'stati', cms: 'static', webRoot: '' };

test('адрес статьи и раздел', () => {
  assert.equal(sectionPath('stati'), '/stati/');
  assert.equal(sectionPath('/blog/'), '/blog/');
  assert.equal(articleUrl(site, 'x'), 'https://septik-ek.ru/stati/x/');
});

test('шаблон страницы: мета, canonical, og, JSON-LD, экранирование', () => {
  const html = renderPage({ article, site, project: { name: 'Компания' }, images: { cover: 'cover.svg', hero: 'hero.svg' }, publishedAt: '2026-12-10T07:00:00.000Z' });
  assert.match(html, /<title>Как выбрать септик — Компания<\/title>/);
  assert.match(html, /<meta name="description" content="Описание &quot;с кавычками&quot;">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/septik-ek.ru\/stati\/kak-vybrat-septik\/">/);
  assert.match(html, /og:image" content="https:\/\/septik-ek.ru\/stati\/kak-vybrat-septik\/cover.svg"/);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /<img src="hero.svg"/);
});

test('без SSH — тестовая публикация в data/published/<projectId>/<slug>/', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'seo-pub-'));
  const images = [{ role: 'cover', type: 'image/svg+xml', bytes: Buffer.from('<svg/>') }, { role: 'hero', type: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8]) }];
  const result = await publishArticle({ article, site, project: { name: 'Компания' }, images, ssh: null, dataDir });
  assert.equal(result.mode, 'dry-run');
  assert.equal(result.url, 'https://septik-ek.ru/stati/kak-vybrat-septik/');
  const dir = join(dataDir, 'published', 'p1', 'kak-vybrat-septik');
  assert.ok(existsSync(join(dir, 'cover.svg')) && existsSync(join(dir, 'hero.jpg')));
  assert.match(readFileSync(join(dir, 'index.html'), 'utf8'), /Как выбрать септик/);
});

test('SEO_PUBLISH_DRY_RUN=1 — тестовая публикация даже при настроенном SSH', async () => {
  process.env.SEO_PUBLISH_DRY_RUN = '1';
  try {
    const dataDir = mkdtempSync(join(tmpdir(), 'seo-pub-'));
    const result = await publishArticle({ article, site: { ...site, webRoot: '/var/www/site' }, images: [], dataDir,
      ssh: { settings: { host: '203.0.113.1', username: 'u' }, secret: 'key' } });
    assert.equal(result.mode, 'dry-run');
  } finally { delete process.env.SEO_PUBLISH_DRY_RUN; }
});
