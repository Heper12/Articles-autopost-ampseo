import { publicationTimeZone, wallMinute } from './time-zone.mjs';

// All mutations run inside the server's BEGIN IMMEDIATE transaction.
export function materialTariffs(db, transaction, RequestError, clock = Date.now) {
  const monthNow = () => wallMinute(clock(), publicationTimeZone).slice(0, 7);
  transaction(() => {
    const firstInstall = !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='post_allowances'").get();
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_tariffs (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        base INTEGER NOT NULL, revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tariff_extras (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        month TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY(project_id, month)
      );
      CREATE TABLE IF NOT EXISTS post_allowances (
        post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, month TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS post_allowances_month ON post_allowances(project_id, month);
      CREATE TRIGGER IF NOT EXISTS refund_unfinished_posts AFTER UPDATE OF status ON batches
        WHEN NEW.status = 'failed' BEGIN
          DELETE FROM post_allowances WHERE post_id IN (
            SELECT id FROM posts WHERE batch_id = NEW.id AND content IS NULL
          );
        END;
    `);
    if (firstInstall) {
      // Earlier versions recorded only the batch creation date. Keep existing
      // completed posts and in-flight work in their original billing month.
      db.exec(`INSERT INTO post_allowances (post_id, project_id, month)
        SELECT p.id, b.project_id, strftime('%Y-%m', b.created_at, '+3 hours')
        FROM posts p JOIN batches b ON b.id = p.batch_id
        WHERE p.content IS NOT NULL OR b.status IN ('queued','running')`);
    }
  });
  const settings = db.prepare('SELECT base, revision FROM project_tariffs WHERE project_id = ?');
  const extra = db.prepare('SELECT amount FROM tariff_extras WHERE project_id = ? AND month = ?');
  const volume = db.prepare(`SELECT COUNT(*) AS occupied, COUNT(p.content) AS completed
    FROM post_allowances a JOIN posts p ON p.id = a.post_id WHERE a.project_id = ? AND a.month = ?`);
  function view(projectId, month = monthNow()) {
    const {base, revision} = settings.get(projectId) || {base:30, revision:0};
    const additional = extra.get(projectId, month)?.amount || 0;
    const {occupied, completed} = volume.get(projectId, month);
    const limit = base + additional;
    return {month, base, additional, limit, completed, reserved:occupied-completed, remaining:Math.max(0,limit-occupied), revision};
  }
  function update(projectId, input) {
    const current = view(projectId);
    if (input.month !== current.month || input.revision !== current.revision) {
      throw new RequestError(409,'Тариф изменился или начался новый месяц. Откройте тариф заново.');
    }
    for (const value of [input.base, input.additional]) {
      if (!Number.isSafeInteger(value) || value < 0 || value > 1000000) {
        throw new RequestError(400,'Объём должен быть целым числом от 0 до 1 000 000.');
      }
    }
    db.prepare(`INSERT INTO project_tariffs VALUES (?,?,1) ON CONFLICT(project_id)
      DO UPDATE SET base=excluded.base, revision=project_tariffs.revision+1`).run(projectId, input.base);
    db.prepare(`INSERT INTO tariff_extras VALUES (?,?,?) ON CONFLICT(project_id,month)
      DO UPDATE SET amount=excluded.amount`).run(projectId, current.month, input.additional);
    return view(projectId, current.month);
  }
  const pending = db.prepare(`SELECT p.id FROM posts p WHERE p.batch_id = ? AND p.content IS NULL
    AND NOT EXISTS (SELECT 1 FROM post_allowances a WHERE a.post_id=p.id)`);
  const reservePost = db.prepare('INSERT INTO post_allowances VALUES (?,?,?)');
  function reserve(batch) {
    const posts = pending.all(batch.id);
    if (!posts.length) return;
    const usage = view(batch.project_id);
    if (posts.length > usage.remaining) {
      throw new RequestError(409, `На этот месяц осталось материалов: ${usage.remaining}. Для запуска требуется: ${posts.length}. Обратитесь к владельцу для увеличения объёма.`);
    }
    for (const post of posts) reservePost.run(post.id, batch.project_id, usage.month);
  }
  return {view, update, reserve};
}
