// Учёт расхода ИИ: каждый ответ Z.AI (и других провайдеров генератора пакетов) пишется в ai_usage.
// Контекст (проект, статья) передаётся через AsyncLocalStorage: usageContext.run({ projectId, articleId }, fn).
import { AsyncLocalStorage } from 'node:async_hooks';

export const usageContext = new AsyncLocalStorage();
let sink = null;

// usage из ответа API (OpenAI-совместимый формат: prompt_tokens / completion_tokens / total_tokens).
export function tokensOf(usage) {
  const tokensIn = Number(usage?.prompt_tokens ?? usage?.input_tokens) || 0;
  const tokensOut = Number(usage?.completion_tokens ?? usage?.output_tokens) || Math.max(0, (Number(usage?.total_tokens) || 0) - tokensIn);
  return { tokensIn, tokensOut };
}

// kind: text | image | package. Без зарегистрированной БД (тесты модулей) — ничего не делает.
export function recordUsage({ kind, model = '', tokensIn = 0, tokensOut = 0, images = 0, projectId, articleId }) {
  if (!sink) return;
  const context = usageContext.getStore() || {};
  try {
    sink.run(new Date().toISOString(), projectId ?? context.projectId ?? null, articleId ?? context.articleId ?? null, kind, String(model || ''),
      Math.max(0, Math.round(tokensIn)), Math.max(0, Math.round(tokensOut)), Math.max(0, Math.round(images)));
  } catch {}
}

export function createAiUsage(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ai_usage (
    ts TEXT NOT NULL, project_id TEXT, article_id TEXT, kind TEXT NOT NULL, model TEXT NOT NULL DEFAULT '',
    tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, images INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS ai_usage_ts ON ai_usage(ts);
  CREATE INDEX IF NOT EXISTS ai_usage_article ON ai_usage(article_id);`);
  sink = db.prepare('INSERT INTO ai_usage (ts, project_id, article_id, kind, model, tokens_in, tokens_out, images) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const sum = "COALESCE(SUM(tokens_in), 0) AS tokensIn, COALESCE(SUM(tokens_out), 0) AS tokensOut, COALESCE(SUM(images), 0) AS images, COUNT(*) AS requests";

  // Расход статьи: текст (с перегенерациями) и картинки.
  function article(articleId) {
    const rows = db.prepare(`SELECT kind, ${sum} FROM ai_usage WHERE article_id = ? GROUP BY kind`).all(articleId);
    const text = rows.find((row) => row.kind === 'text') || { tokensIn: 0, tokensOut: 0, requests: 0 };
    const image = rows.find((row) => row.kind === 'image') || { images: 0 };
    return { text: { tokensIn: text.tokensIn, tokensOut: text.tokensOut, requests: text.requests }, images: image.images, totalTokens: text.tokensIn + text.tokensOut };
  }
  const spentSince = (from) => db.prepare(`SELECT ${sum} FROM ai_usage WHERE ts >= ?`).get(from || '0000');

  // Статистика: по дням (UTC) × сайтам, итоги, по сайтам.
  function report({ from, to, projectId } = {}) {
    const filter = ['substr(u.ts, 1, 10) >= ?', 'substr(u.ts, 1, 10) <= ?'];
    const args = [from, to];
    if (projectId) { filter.push('u.project_id = ?'); args.push(projectId); }
    const where = filter.join(' AND ');
    const named = (alias) => `COALESCE(SUM(${alias}.tokens_in), 0) AS tokensIn, COALESCE(SUM(${alias}.tokens_out), 0) AS tokensOut, COALESCE(SUM(${alias}.images), 0) AS images, COUNT(*) AS requests`;
    const days = db.prepare(`SELECT substr(u.ts, 1, 10) AS date, u.project_id AS projectId, COALESCE(p.name, '—') AS projectName, ${named('u')}
      FROM ai_usage u LEFT JOIN projects p ON p.id = u.project_id WHERE ${where} GROUP BY date, u.project_id ORDER BY date, projectName`).all(...args);
    const byProject = db.prepare(`SELECT u.project_id AS projectId, COALESCE(p.name, '—') AS projectName, ${named('u')}
      FROM ai_usage u LEFT JOIN projects p ON p.id = u.project_id WHERE ${where} GROUP BY u.project_id ORDER BY tokensIn + tokensOut DESC`).all(...args);
    const byKind = db.prepare(`SELECT u.kind, ${named('u')} FROM ai_usage u WHERE ${where} GROUP BY u.kind`).all(...args);
    const totals = db.prepare(`SELECT ${named('u')} FROM ai_usage u WHERE ${where}`).get(...args);
    return { from, to, projectId: projectId || null, days, byProject, byKind, totals };
  }

  return { article, spentSince, report, close: () => { sink = null; } };
}

const csvCell = (value) => { const text = String(value ?? ''); return /[",;\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
export function usageCsv(report) {
  const lines = [['Дата (UTC)', 'Сайт', 'Токены на входе', 'Токены на выходе', 'Всего токенов', 'Картинки', 'Запросы']];
  for (const row of report.days) lines.push([row.date, row.projectName, row.tokensIn, row.tokensOut, row.tokensIn + row.tokensOut, row.images, row.requests]);
  const t = report.totals;
  lines.push(['Итого', '', t.tokensIn, t.tokensOut, t.tokensIn + t.tokensOut, t.images, t.requests]);
  return '﻿' + lines.map((line) => line.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
