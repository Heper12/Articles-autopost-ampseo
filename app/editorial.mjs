import { createHash } from 'node:crypto';

const words = text => Array.from(text.matchAll(/[\p{L}\p{N}]+/gu), m => ({
  value:m[0].toLowerCase().replaceAll('ё','е'), start:m.index, end:m.index+m[0].length
}));
const phrase = (tokens, index) => tokens.slice(index,index+6).map(token => token.value).join(' ');

export function projectMatches(text, rows) {
  const tokens = words(text);
  const phrases = new Map();
  for (let i=0; i+6<=tokens.length; i++) phrases.set(phrase(tokens,i),i);
  let compared = 0;
  const examples = [];
  for (const row of rows) {
    compared++;
    if (examples.length >= 5) continue;
    for (const otherText of Object.values(JSON.parse(row.content))) {
      if (typeof otherText !== 'string') continue;
      const other = words(otherText);
      let found = false;
      for (let i=0; i+6<=other.length; i++) {
        const j = phrases.get(phrase(other,i));
        if (j === undefined) continue;
        let k=6;
        while (j+k<tokens.length && i+k<other.length && other[i+k].value===tokens[j+k].value) k++;
        examples.push({title:row.title, quote:text.slice(tokens[j].start,tokens[j+k-1].end).slice(0,300)});
        found=true;
        break;
      }
      if (found) break;
    }
  }
  return {compared, examples};
}

export function editorialChecks(db, review) {
  db.exec(`CREATE TABLE IF NOT EXISTS editorial_reviews (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    channel TEXT NOT NULL, digest TEXT NOT NULL, notes TEXT NOT NULL,
    PRIMARY KEY(post_id,channel))`);
  const corpus=db.prepare(`SELECT p.title,p.content FROM posts p JOIN batches b ON b.id=p.batch_id
    WHERE b.project_id=? AND p.id<>? AND p.content IS NOT NULL ORDER BY b.created_at DESC,p.position LIMIT 1000`);
  const load=db.prepare('SELECT notes FROM editorial_reviews WHERE post_id=? AND channel=? AND digest=?');
  const save=db.prepare('INSERT OR REPLACE INTO editorial_reviews VALUES(?,?,?,?)');
  const running=new Map();
  return async (post,projectId,channel) => {
    const text=JSON.parse(post.content)[channel];
    const matches=projectMatches(text,corpus.iterate(projectId,post.id));
    const digest=createHash('sha256').update(text).digest('hex');
    const saved=load.get(post.id,channel,digest);
    if (saved) return {...matches,notes:JSON.parse(saved.notes)};
    const id=[post.id,channel,digest].join('/');
    if (!running.has(id)) {
      running.set(id,review(text).then(notes => {save.run(post.id,channel,digest,JSON.stringify(notes));return notes;}).finally(()=>running.delete(id)));
    }
    try { return {...matches,notes:await running.get(id)}; }
    catch (error) {
      if (error.status) throw error;
      return {...matches,notes:null};
    }
  };
}
