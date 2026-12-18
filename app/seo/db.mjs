import { sanitizeHtml } from './sanitize.mjs';
import { migrateCms } from './targets.mjs';

export function seoSchema(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS seo_sites (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    domain TEXT NOT NULL DEFAULT '', articles_path TEXT NOT NULL DEFAULT '/blog/',
    cms TEXT NOT NULL DEFAULT 'static', web_root TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'review', per_week INTEGER NOT NULL DEFAULT 3,
    publish_days TEXT NOT NULL DEFAULT '[1,3,5]', publish_time TEXT NOT NULL DEFAULT '10:00',
    author TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS seo_connections (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    settings TEXT NOT NULL DEFAULT '{}', secret BLOB, status TEXT NOT NULL DEFAULT 'unchecked',
    error TEXT NOT NULL DEFAULT '', checked_at TEXT, PRIMARY KEY (project_id, kind)
  );
  CREATE TABLE IF NOT EXISTS seo_analyses (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    status TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'demo', summary TEXT NOT NULL DEFAULT '{}',
    error TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL, finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS seo_analyses_project ON seo_analyses(project_id, started_at DESC);
  CREATE TABLE IF NOT EXISTS seo_pages (
    analysis_id TEXT NOT NULL REFERENCES seo_analyses(id) ON DELETE CASCADE, url TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '', h1 TEXT NOT NULL DEFAULT '', words INTEGER NOT NULL DEFAULT 0,
    depth INTEGER NOT NULL DEFAULT 0, inlinks INTEGER NOT NULL DEFAULT 0, outlinks INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'other', PRIMARY KEY (analysis_id, url)
  );
  CREATE TABLE IF NOT EXISTS seo_links (
    analysis_id TEXT NOT NULL REFERENCES seo_analyses(id) ON DELETE CASCADE,
    from_url TEXT NOT NULL, to_url TEXT NOT NULL, anchor TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS seo_links_analysis ON seo_links(analysis_id, to_url);
  CREATE TABLE IF NOT EXISTS seo_clusters (
    id TEXT PRIMARY KEY, analysis_id TEXT NOT NULL REFERENCES seo_analyses(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL,
    queries TEXT NOT NULL DEFAULT '[]', demand INTEGER NOT NULL DEFAULT 0, landing_url TEXT NOT NULL DEFAULT '',
    position REAL, status TEXT NOT NULL DEFAULT 'need_article'
  );
  CREATE INDEX IF NOT EXISTS seo_clusters_analysis ON seo_clusters(analysis_id, demand DESC);
  CREATE TABLE IF NOT EXISTS seo_articles (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    cluster_id TEXT, status TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', slug TEXT NOT NULL DEFAULT '',
    meta_title TEXT NOT NULL DEFAULT '', meta_description TEXT NOT NULL DEFAULT '', lead TEXT NOT NULL DEFAULT '',
    html TEXT NOT NULL DEFAULT '', keywords TEXT NOT NULL DEFAULT '[]', links TEXT NOT NULL DEFAULT '[]',
    generator TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0, history TEXT NOT NULL DEFAULT '[]',
    scheduled_at TEXT, published_at TEXT, published_url TEXT NOT NULL DEFAULT '', publish_mode TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS seo_articles_project ON seo_articles(project_id, status, updated_at DESC);
  CREATE TABLE IF NOT EXISTS seo_images (
    id TEXT PRIMARY KEY, article_id TEXT NOT NULL REFERENCES seo_articles(id) ON DELETE CASCADE,
    role TEXT NOT NULL, type TEXT NOT NULL, bytes BLOB NOT NULL, prompt TEXT NOT NULL DEFAULT '',
    generator TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS seo_images_article ON seo_images(article_id, role);
  CREATE TABLE IF NOT EXISTS seo_refinements (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    article_id TEXT REFERENCES seo_articles(id) ON DELETE CASCADE, target TEXT NOT NULL,
    note TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS seo_refinements_project ON seo_refinements(project_id, created_at);
  `);
  // Миграции раунда 1: включение автопостинга, постоянные требования, фаза сбоя, пометки публикации и картинок.
  const add = (table, column, definition) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(({ name }) => name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  add('seo_sites', 'enabled', 'INTEGER NOT NULL DEFAULT 0');
  add('seo_sites', 'guidelines', "TEXT NOT NULL DEFAULT ''");
  add('seo_articles', 'failed_phase', 'TEXT');
  add('seo_articles', 'publish_note', "TEXT NOT NULL DEFAULT ''");
  add('seo_articles', 'images_stale', 'INTEGER NOT NULL DEFAULT 0');
  // Старые сбои: публикацией считаем только явные ошибки публикации, остальное — сбой генерации (безопасно: без повторного утверждения не уйдёт).
  db.exec(`UPDATE seo_articles SET failed_phase = CASE WHEN error LIKE '%убликац%' OR error LIKE '%SSH%' OR error LIKE '%MODX%' OR error LIKE '%WordPress%'
    THEN 'publish' ELSE 'generate' END WHERE status = 'failed' AND failed_phase IS NULL`);
  // V2: цель публикации (site.target) и связь статьи с записью на сайте.
  add('seo_sites', 'target_type', 'TEXT');
  add('seo_sites', 'target_settings', "TEXT NOT NULL DEFAULT '{}'");
  add('seo_sites', 'target_secret', 'BLOB');
  add('seo_sites', 'target_status', "TEXT NOT NULL DEFAULT 'unchecked'");
  add('seo_sites', 'target_error', "TEXT NOT NULL DEFAULT ''");
  add('seo_sites', 'target_checked_at', 'TEXT');
  add('seo_articles', 'remote_id', "TEXT NOT NULL DEFAULT ''");
  add('seo_articles', 'checksum', "TEXT NOT NULL DEFAULT ''");
  add('seo_articles', 'site_changed', 'INTEGER NOT NULL DEFAULT 0');
  add('seo_articles', 'site_checked_at', 'TEXT');
  add('seo_articles', 'target_type', "TEXT NOT NULL DEFAULT ''");
  add('seo_articles', 'error_code', "TEXT NOT NULL DEFAULT ''");
  // Палитра картинок проекта и пожелания/промпты картинок статьи.
  add('seo_sites', 'palette', "TEXT NOT NULL DEFAULT ''");
  add('seo_articles', 'image_spec', "TEXT NOT NULL DEFAULT '{}'");
  // HTTP-проверка опубликованного адреса с сервера кабинета: код ответа (0 — сайт не ответил), NULL — не проверялось.
  add('seo_articles', 'site_http', 'INTEGER');
  // Раунд 3: перегенерация картинок опубликованной статьи (статус возврата), картинки не выложены на сайт, отзывы о сервисе.
  add('seo_articles', 'regen_return', 'TEXT');
  add('seo_articles', 'images_pending', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS seo_feedback (
    id TEXT PRIMARY KEY, project_id TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, view TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS seo_feedback_created ON seo_feedback(created_at DESC);`);
  // Сверка с сайтом: статьи нет на сайте (1), проверена (site_checked_at); итог последней сверки — в seo_sites.
  add('seo_articles', 'site_missing', 'INTEGER NOT NULL DEFAULT 0');
  add('seo_sites', 'sync_state', "TEXT NOT NULL DEFAULT ''");
  // Миграция старого cms → target (настройки MODX/WP раньше лежали в SSH-подключении).
  const pending = db.prepare(`SELECT s.project_id, s.cms, s.articles_path, c.settings FROM seo_sites s
    LEFT JOIN seo_connections c ON c.project_id = s.project_id AND c.kind = 'ssh' WHERE s.target_type IS NULL`).all();
  const update = db.prepare('UPDATE seo_sites SET target_type = ?, target_settings = ? WHERE project_id = ?');
  for (const row of pending) {
    let ssh = {};
    try { ssh = JSON.parse(row.settings || '{}'); } catch {}
    const target = migrateCms(row.cms, ssh, row.articles_path);
    update.run(target.type, JSON.stringify(target.settings), row.project_id);
  }
  // Пересанитизация текстов статей: исправляет вложенность в версиях, сохранённых до нормализации списков.
  const fix = db.prepare('UPDATE seo_articles SET html = ? WHERE id = ?');
  for (const row of db.prepare("SELECT id, html FROM seo_articles WHERE html <> ''").all()) {
    const clean = sanitizeHtml(row.html);
    if (clean !== row.html) fix.run(clean, row.id);
  }
}
