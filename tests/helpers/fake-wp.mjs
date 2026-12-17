#!/usr/bin/env node
// Заглушка WP-CLI для тестов адаптеров: состояние — wp-state.json рядом с --path, журнал вызовов — calls.log.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const args = process.argv.slice(2);
const root = (args.find((arg) => arg.startsWith('--path=')) || '--path=.').slice(7);
const rest = args.filter((arg) => !arg.startsWith('--path='));
const opts = Object.fromEntries(rest.filter((arg) => arg.startsWith('--')).map((arg) => { const [k, ...v] = arg.slice(2).split('='); return [k, v.join('=')]; }));
const pos = rest.filter((arg) => !arg.startsWith('--'));
const file = join(root, 'wp-state.json');
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { next: 21, posts: {}, types: [{ name: 'post', label: 'Записи' }, { name: 'page', label: 'Страницы' }, { name: 'service', label: 'Полезные статьи' }], categories: [], plugin: 'active' };
const save = () => writeFileSync(file, JSON.stringify(state));
appendFileSync(join(root, 'calls.log'), rest.join(' ') + '\n');
const checksum = (html) => createHash('sha256').update(String(html).replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim()).digest('hex');
const out = (value) => { process.stdout.write(typeof value === 'string' ? value + '\n' : JSON.stringify(value) + '\n'); process.exit(0); };
const cmd = pos.slice(0, 2).join(' ');

if (cmd === 'core version') out('6.7');
if (cmd === 'post-type list') out(state.types);
if (cmd === 'term list') out(state.categories);
if (cmd === 'plugin is-active') process.exit(state.plugin === 'active' ? 0 : 1);
if (cmd === 'plugin is-installed') process.exit(state.plugin ? 0 : 1);
if (cmd === 'option get') out(state.home || 'https://a.ru');
if (cmd === 'post list') {
  const list = Object.values(state.posts).filter((post) => post.type === (opts.post_type || 'post') && (!opts.meta_key || post.meta[opts.meta_key] === opts.meta_value) && (!opts.name || post.slug === opts.name) && (!opts.post__in || opts.post__in.split(',').includes(post.id)));
  if (opts.field === 'url') out(list.map((post) => `https://a.ru/${post.type === 'post' ? '' : post.type + '/'}${post.slug}/`).join('\n'));
  out(opts.format === 'count' ? String(list.length) : list.map((post) => post.id).join(' '));
}
if (cmd === 'post meta') {
  const post = state.posts[pos[3]] || state.media?.[pos[3]];
  if (pos[2] === 'get') { const value = post?.meta?.[pos[4]]; if (value === undefined || value === '') process.exit(1); out(String(value)); }
  if (pos[2] === 'update') { post.meta[pos[4]] = pos[5]; save(); out('Success'); }
}
if (cmd === 'post get') {
  const post = state.posts[pos[2]];
  if (!post && state.media?.[pos[2]]) out(opts.field === 'guid' ? `https://a.ru/wp-content/uploads/${state.media[pos[2]].file}` : '');
  if (!post) { process.stderr.write('Error: Could not find the post\n'); process.exit(1); }
  out(opts.field === 'post_content' ? post.content : post[opts.field.replace('post_', '')] ?? '');
}
if (cmd === 'post create' || cmd === 'post update') {
  const id = cmd === 'post create' ? String(state.next++) : pos[2];
  const contentFile = cmd === 'post create' ? pos[2] : pos[3];
  const post = state.posts[id] || { id, type: opts.post_type, meta: {}, terms: {} };
  Object.assign(post, { slug: opts.post_name, title: opts.post_title, content: readFileSync(contentFile, 'utf8'), category: opts.post_category || post.category });
  Object.assign(post.meta, JSON.parse(opts.meta_input || '{}'));
  state.posts[id] = post;
  save();
  out(cmd === 'post create' ? id : 'Success: Updated post.');
}
if (cmd === 'post term') { state.posts[pos[3]].terms[pos[4]] = pos[5]; save(); out('Success'); }
if (cmd === 'media import') {
  state.media ||= {};
  const id = String(state.next++);
  state.media[id] = { file: pos[2].split('/').at(-1), post: opts.post_id || '', featured: 'featured_image' in opts, meta: {} };
  if ('featured_image' in opts && state.posts[opts.post_id]) state.posts[opts.post_id].thumbnail = id;
  save();
  out(id);
}
// Команды плагина AMP Content
if (cmd === 'amp-content ping') out({ ok: true, version: '1.0.0' });
if (cmd === 'amp-content status') {
  const post = Object.values(state.posts).find((item) => item.meta.amp_id === pos[2]);
  out(post ? { exists: true, id: Number(post.id), checksum: checksum(post.content) } : { exists: false });
}
if (cmd === 'amp-content publish') {
  const data = JSON.parse(readFileSync(pos[2], 'utf8'));
  let post = Object.values(state.posts).find((item) => item.meta.amp_id === data.ampId);
  const created = !post;
  if (!post) { post = { id: String(state.next++), type: 'amp_article', meta: {}, terms: {} }; state.posts[post.id] = post; }
  Object.assign(post, { slug: data.slug, title: data.title, content: data.content, images: Object.fromEntries(Object.entries(data.images).map(([role, image]) => [role, existsSync(image.path)])) });
  Object.assign(post.meta, { amp_id: data.ampId, amp_revision: String(data.revision), amp_checksum: checksum(data.content) });
  save();
  out({ id: Number(post.id), url: `https://a.ru/stati/${data.slug}/`, checksum: checksum(data.content), created });
}
process.stderr.write(`unknown command: ${rest.join(' ')}\n`);
process.exit(1);
