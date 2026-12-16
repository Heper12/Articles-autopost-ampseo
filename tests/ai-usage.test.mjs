// Учёт токенов ИИ (ai_usage), расчётный баланс, отчёт и CSV; Топвизор без проверок позиций не блокирует анализ.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createAiSettings } from '../app/ai-settings.mjs';
import { createAiUsage, recordUsage, tokensOf, usageContext, usageCsv } from '../app/ai-usage.mjs';
import { zaiArticle, zaiImage } from '../app/seo/writer.mjs';
import { analyze } from '../app/seo/analysis.mjs';
import { load } from '../app/seo/sources/index.mjs';
import { noChecksNote, topvisorCheck, topvisorReal } from '../app/seo/sources/topvisor.mjs';

class RequestError extends Error { constructor(status, message) { super(message); this.status = status; } }
const context = { project: { name: 'А' }, site: { domain: 'a.ru', author: '' }, cluster: { name: 'септик', queries: [{ q: 'септик' }], landingUrl: '' }, pages: [], existingTitles: [], refinements: [] };

test('ai_usage: usage из ответа Z.AI (текст), картинки штуками, контекст проекта/статьи, отчёт по дням × сайтам, CSV, расчётный баланс', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT); INSERT INTO projects VALUES ('p1', 'Сайт 1'), ('p2', 'Сайт 2')");
  const usage = createAiUsage(db);
  try {
    const content = JSON.stringify({ title: 'Т', slug: 't', metaTitle: 'М', metaDescription: 'Д', lead: 'Л', html: '<p>' + 'Текст статьи. '.repeat(60) + '</p>', keywords: [], links: [] });
    const http = async () => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 1200, completion_tokens: 3400, total_tokens: 4600 } }));
    await usageContext.run({ projectId: 'p1', articleId: 'a1' }, () => zaiArticle(context, { apiKey: 'k', model: 'glm-5.3', http }));
    // Ответ «упёрся в лимит» — токены всё равно потрачены и учтены
    const cut = async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }], usage: { prompt_tokens: 100, completion_tokens: 900 } }));
    await assert.rejects(usageContext.run({ projectId: 'p1', articleId: 'a1' }, () => zaiArticle(context, { apiKey: 'k', model: 'glm-5.3', http: cut })));
    const imageHttp = async (url) => url.includes('generations') ? Response.json({ data: [{ url: 'https://cdn.z.ai/x.png' }] }) : new Response(Buffer.from([1, 2]));
    await usageContext.run({ projectId: 'p1', articleId: 'a1' }, () => zaiImage('k', 'prompt', '1568x1056', { http: imageHttp, normalize: async (bytes) => ({ type: 'image/jpeg', bytes }) }));
    usageContext.run({ projectId: 'p2' }, () => recordUsage({ kind: 'package', model: 'glm-5.3', ...tokensOf({ prompt_tokens: 50, total_tokens: 80 }) }));
    assert.deepEqual(usage.article('a1'), { text: { tokensIn: 1300, tokensOut: 4300, requests: 2 }, images: 1, totalTokens: 5600 });
    const today = new Date().toISOString().slice(0, 10);
    const report = usage.report({ from: today, to: today });
    assert.deepEqual(report.days.map((row) => [row.projectName, row.tokensIn + row.tokensOut, row.images]), [['Сайт 1', 5600, 1], ['Сайт 2', 80, 0]]);
    assert.deepEqual([report.totals.tokensIn, report.totals.tokensOut, report.totals.images, report.totals.requests], [1350, 4330, 1, 4]);
    assert.equal(usage.report({ from: today, to: today, projectId: 'p2' }).totals.requests, 1);
    const csv = usageCsv(report);
    assert.match(csv, /^﻿Дата \(UTC\);Сайт;/);
    assert.match(csv, new RegExp(`${today};Сайт 1;1300;4300;5600;1;3`));
    assert.match(csv, /Итого;;1350;4330;5680;1;4/);

    const settings = createAiSettings({ db, key: randomBytes(32), RequestError, usage });
    assert.equal(settings.view().balance, null, 'без пакета остаток не считается');
    const view = settings.save({ tokenPackage: 10_000, periodStart: today });
    assert.deepEqual({ ...view.balance, note: undefined }, { estimated: true, tokenPackage: 10_000, periodStart: today, spentTokens: 5680, images: 1, remaining: 4320, note: undefined });
    assert.match(view.balance.note, /расчётный/);
    assert.equal(settings.save({ periodStart: '2999-01-01' }).balance.remaining, 10_000);
    assert.throws(() => settings.save({ tokenPackage: -5 }), /целое/);
    assert.throws(() => settings.save({ periodStart: '01.12.2026' }), /ГГГГ-ММ-ДД/);
    settings.close();
  } finally { usage.close(); }
});

test('Топвизор без проверок позиций: анализ без позиций, источник не «демо» (публикация не блокируется), предупреждение', async () => {
  const http = async (url) => url.endsWith('projects_2/projects')
    ? Response.json({ result: [{ id: 5, searchers: [{ regions: [{ index: 3 }] }] }] })
    : Response.json({ result: { headers: { dates: [] }, keywords: [{ name: 'септик', positionsData: {} }] } });
  const connection = { settings: { userId: '1', projectId: '5' }, secret: 'k' };
  const empty = await topvisorReal(connection, { http });
  assert.deepEqual({ source: empty.source, positions: empty.positions }, { source: 'empty', positions: [] });
  assert.match(await topvisorCheck(connection, { http }), /ещё не было проверок позиций/);
  const failing = await load('topvisor', { settings: { userId: 'x' }, secret: 'k' }, 'a.ru');
  assert.equal(failing.source, 'error');
  assert.ok(!failing.failed, 'сбой Топвизора не подмешивает демо');
  const result = analyze({ crawl: { source: 'off', pages: [], links: [] }, gsc: { source: 'real', rows: [{ q: 'септик', clicks: 1, impressions: 100, position: 8, page: 'https://a.ru/s/' }] }, topvisor: empty, wordstat: { source: 'off' } });
  assert.equal(result.summary.sources.topvisor, 'empty');
  assert.ok(result.summary.notes.some((note) => note.includes(noChecksNote)));
  assert.ok(!result.summary.failed.includes('topvisor'));
});
