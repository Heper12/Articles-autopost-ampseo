import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

export const pilotProvider = 'studio-qwen';
const leaseMs = 120_000;
const previewLifetime = 60 * 60_000;
const imageLifetime = 24 * 60 * 60_000;

export function createStudioQueue(db, config, transaction, RequestError, applyResult) {
  if (!config) return null;
  if (!config.projectId || !/^[\da-f]{64}$/.test(config.keyHash)) throw new Error('Invalid Qwen pilot configuration');
  const keyHash = Buffer.from(config.keyHash, 'hex');
  db.exec(`CREATE TABLE IF NOT EXISTS studio_tasks (
    id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, post_id TEXT, revision INTEGER, payload TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'waiting', lease TEXT, until_ms INTEGER NOT NULL DEFAULT 0,
    result TEXT, created_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS studio_tasks_batch ON studio_tasks(batch_id, state);
  CREATE INDEX IF NOT EXISTS studio_tasks_post ON studio_tasks(post_id, kind);
  CREATE TABLE IF NOT EXISTS studio_image_results (
    task_id TEXT PRIMARY KEY REFERENCES studio_tasks(id) ON DELETE CASCADE, type TEXT NOT NULL, bytes BLOB NOT NULL
  );`);
  const insert = db.prepare('INSERT INTO studio_tasks (id,batch_id,kind,post_id,revision,payload,created_ms) VALUES (?,?,?,?,?,?,?)');
  const next = db.prepare(`SELECT t.* FROM studio_tasks t JOIN batches b ON b.id=t.batch_id
    WHERE b.project_id=? AND (b.provider='studio-qwen' OR t.kind='image')
      AND (t.state='waiting' OR (t.state='working' AND t.until_ms<=?))
      AND (t.kind IN ('preview','image') OR b.status IN ('planning','queued','running'))
    ORDER BY t.created_ms,t.rowid LIMIT 1`);
  const leased = db.prepare(`SELECT t.* FROM studio_tasks t JOIN batches b ON b.id=t.batch_id
    WHERE t.id=? AND t.lease=? AND t.state='working' AND b.project_id=? AND t.until_ms>?
      AND (t.kind IN ('preview','image') OR b.status IN ('planning','queued','running'))`);
  const cleanup = db.prepare("DELETE FROM studio_tasks WHERE kind='preview' AND created_ms<?");
  const cleanupImages = db.prepare("DELETE FROM studio_tasks WHERE kind='image' AND state IN ('done','failed') AND until_ms<?");
  const latest = db.prepare(`SELECT id,state,payload,result FROM studio_tasks WHERE kind='image' AND post_id=? AND revision=?
    AND (state IN ('waiting','working') OR until_ms>=?) ORDER BY rowid DESC LIMIT 1`);
  const readBytes = db.prepare(`SELECT i.type,i.bytes FROM studio_image_results i JOIN studio_tasks t ON t.id=i.task_id
    WHERE t.id=? AND t.post_id=? AND t.revision=? AND t.state='done' AND t.until_ms>=?`);
  const status = db.prepare('UPDATE batches SET status=?, error=? WHERE id=?');
  const remove = db.prepare('DELETE FROM studio_tasks WHERE id=?');

  function enqueue(batchId, kind, payload, post) {
    const id = randomUUID();
    insert.run(id, batchId, kind, post?.id ?? null, post?.revision ?? null, JSON.stringify(payload), Date.now());
    return id;
  }
  function claim() {
    return transaction(() => {
      const now = Date.now();
      cleanup.run(now-previewLifetime);
      cleanupImages.run(now);
      const row = next.get(config.projectId,now);
      if (!row) return {};
      const lease = randomUUID();
      db.prepare("UPDATE studio_tasks SET state='working',lease=?,until_ms=? WHERE id=?").run(lease,now+leaseMs,row.id);
      if (row.kind === 'post') status.run('running','',row.batch_id);
      return { id:row.id, lease, kind:row.kind, input:JSON.parse(row.payload) };
    });
  }
  function update(action, data) {
    return transaction(() => {
      const now = Date.now();
      const row = leased.get(String(data.id),String(data.lease),config.projectId,now);
      if (!row) throw new RequestError(409,'Задание передано на повторную обработку.');
      if (action === 'renew') {
        db.prepare('UPDATE studio_tasks SET until_ms=? WHERE id=?').run(now+leaseMs,row.id);
      } else if (action === 'image') {
        if (row.kind !== 'image') throw new RequestError(400,'Задание не ожидает изображения.');
        db.prepare('INSERT INTO studio_image_results VALUES (?,?,?)').run(row.id,data.image.type,data.image.bytes);
        db.prepare("UPDATE studio_tasks SET state='done',lease=NULL,until_ms=? WHERE id=?").run(now+imageLifetime,row.id);
      } else if (data.error) {
        const error = String(data.error).slice(0,300);
        db.prepare("UPDATE studio_tasks SET state='failed',result=?,lease=NULL,until_ms=? WHERE id=?").run(error,now+imageLifetime,row.id);
        if (row.kind === 'post' || row.kind === 'plan') status.run('failed',error,row.batch_id);
      } else {
        if (row.kind === 'image') throw new RequestError(400,'Загрузите готовое изображение.');
        const payload = JSON.parse(row.payload);
        if (row.kind === 'plan') {
          const topics = data.result;
          if (!Array.isArray(topics) || topics.length !== payload.count || topics.some(t=>typeof t!=='string'||!t.trim()||t.length>180) ||
              payload.supplied.some((t,i)=>t!==topics[i])) throw new RequestError(400,'Некорректный план.');
          applyResult(row, topics);
          remove.run(row.id);
        } else {
          const content = {};
          for (const channel of payload.channels) {
            const text = data.result?.[channel];
            if (typeof text !== 'string' || !text.trim() || text.length>10000) throw new RequestError(400,'Некорректный текст.');
            content[channel] = text.trim();
          }
          if (row.kind === 'preview') {
            db.prepare("UPDATE studio_tasks SET state='done',result=?,payload='{}',lease=NULL WHERE id=?").run(JSON.stringify(content),row.id);
          } else {
            applyResult(row, content);
            remove.run(row.id);
          }
        }
      }
      return {ok:true};
    });
  }
  function retry(batch) {
    const rows = db.prepare("SELECT kind FROM studio_tasks WHERE batch_id=? AND kind IN ('plan','post') AND state='failed'").all(batch.id);
    if (batch.status!=='failed' || !rows.length) throw new RequestError(409,'Пакет уже обрабатывается.');
    db.prepare("UPDATE studio_tasks SET state='waiting',result=NULL,lease=NULL WHERE batch_id=? AND state='failed' AND kind IN ('plan','post')").run(batch.id);
    status.run(rows.some(row=>row.kind==='plan')?'planning':'queued','',batch.id);
  }
  function preview(id,post) {
    const row = db.prepare("SELECT revision,state,result FROM studio_tasks WHERE id=? AND post_id=? AND kind='preview' AND created_ms>=?").get(id,post.id,Date.now()-previewLifetime);
    if (!row) throw new RequestError(404,'Предпросмотр истёк. Запросите новую версию.');
    if (row.revision!==post.revision) throw new RequestError(409,'Текст уже изменился. Откройте публикацию заново.');
    if (row.state==='failed') throw new RequestError(502,row.result);
    return row.state==='done' ? {content:JSON.parse(row.result)} : {pending:id};
  }
  function imageState(post) {
    const row = latest.get(post.id,post.revision,Date.now());
    if (!row) return {state:'idle'};
    return {id:row.id, state:row.state, prompt:JSON.parse(row.payload).prompt, error:row.result || undefined};
  }
  function startImage(post, prompt) {
    const existing = imageState(post);
    if (existing.state === 'working' || existing.state === 'waiting') {
      if (existing.prompt === prompt) return existing;
      throw new RequestError(409,'Уже создаётся изображение. Дождитесь результата.');
    }
    db.prepare("DELETE FROM studio_tasks WHERE kind='image' AND post_id=?").run(post.id);
    enqueue(post.batch_id,'image',{prompt},post);
    return imageState(post);
  }
  function imageBytes(post,id) {
    const row = readBytes.get(id,post.id,post.revision,Date.now());
    if (!row) throw new RequestError(409,'Предпросмотр уже недоступен. Создайте изображение заново.');
    return row;
  }
  return {projectId:config.projectId, enqueue, retry, preview, claim, update, imageState, startImage, imageBytes,
    discardImage:id=>remove.run(id),
    authorized: key => typeof key==='string' && timingSafeEqual(keyHash,createHash('sha256').update(key).digest())};
}
