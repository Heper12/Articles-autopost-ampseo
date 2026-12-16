import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { imageInfo } from './media.mjs';

const api = 'https://graph.instagram.com/v25.0/';
const mediaDuration = 15 * 60;
const validId = /^[1-9][0-9]{0,24}$/;
const mediaPath = /^\/media\/instagram\/([a-f0-9-]{36})\/([0-9]{10})-([a-f0-9]{64})-([a-f0-9]{64})\.jpg$/;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

export class InstagramRejected extends Error {}

export function instagramContentIssue(text, image) {
  if (typeof text !== 'string' || !text.trim() || Array.from(text).length > 2200) {
    return 'Подпись для Instagram должна содержать до 2200 символов.';
  }
  if (image?.type !== 'image/jpeg') return 'Для автоотправки в Instagram прикрепите изображение JPG.';
  const size = imageInfo(Buffer.from(image.bytes), image.type);
  const ratio = size ? size.width / size.height : 0;
  if (ratio < 0.8 || ratio > 1.91) return 'Для Instagram выберите JPG с пропорциями от 4:5 до 1.91:1.';
  return '';
}

async function graph(http, token, path, method = 'GET', params = {}) {
  const url = new URL(path, api);
  const values = new URLSearchParams(params);
  if (method === 'GET') url.search = values.toString();
  const response = await http(url.href, {
    method, redirect: 'error', signal: AbortSignal.timeout(12_000),
    headers: { Authorization: `Bearer ${token}` },
    ...(method === 'POST' ? { body: values } : {}),
  });
  const data = await response.json();
  const code = data?.error?.code;
  if (response.status >= 400 && response.status < 500 && Number.isInteger(code) && ![1, 2].includes(code)) {
    throw new InstagramRejected(`Instagram отклонил запрос (код ${code}). Проверьте ключ, права и изображение.`);
  }
  if (!response.ok || data?.error || !data) throw new Error('Instagram response missing');
  return data;
}

export function instagramPublishing({ http, key, publicOrigin, image }) {
  const origin = URL.parse(publicOrigin || '')?.protocol === 'https:' ? new URL(publicOrigin).origin : '';
  const mediaKey = key && createHmac('sha256', key).update('irinochi instagram media').digest();
  const enabled = Boolean(origin && mediaKey);
  const sign = (postId, expires, checksum) => createHmac('sha256', mediaKey)
    .update(`${postId}/${expires}/${checksum}`).digest('hex');
  return {
    enabled,
    media(path, time = Date.now()) {
      const match = enabled && mediaPath.exec(path);
      if (!match) return;
      const [, postId, expires, checksum, proof] = match;
      const remaining = Number(expires) - Math.floor(time / 1000);
      if (remaining <= 0 || remaining > mediaDuration ||
        !timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(sign(postId, expires, checksum), 'hex'))) return;
      const photo = image(postId);
      if (photo?.type === 'image/jpeg' && hash(photo.bytes) === checksum) return photo;
    },
    async check(token, account) {
      const profile = await graph(http, token, 'me', 'GET', { fields: 'user_id,username' });
      if (String(profile.user_id ?? profile.id) !== account || typeof profile.username !== 'string') {
        throw new InstagramRejected('Ключ Instagram относится к другому аккаунту.');
      }
      return `Аккаунт @${profile.username} доступен. Право публикации подтвердит пробный пост.`;
    },
    async prepare(job, token, text, time) {
      const problem = instagramContentIssue(text, job.image);
      if (problem) throw new InstagramRejected(problem);
      if (!enabled) throw new InstagramRejected('Для Instagram нужен кабинет с действующим HTTPS.');
      const expires = Math.floor(time / 1000) + mediaDuration;
      const checksum = hash(job.image.bytes);
      const assetUrl = `${origin}/media/instagram/${job.post_id}/${expires}-${checksum}-${sign(job.post_id, expires, checksum)}.jpg`;
      const { id } = await graph(http, token, `${job.target}/media`, 'POST', { image_url: assetUrl, caption: text });
      if (!validId.test(id || '')) throw new Error('Instagram container ID missing');
      return String(id);
    },
    async status(token, container) {
      const { status_code } = await graph(http, token, container, 'GET', { fields: 'status_code' });
      return status_code;
    },
    async publish(token, account, container) {
      const { id } = await graph(http, token, `${account}/media_publish`, 'POST', { creation_id: container });
      if (!validId.test(id || '')) throw new Error('Instagram publication ID missing');
      try {
        const { permalink } = await graph(http, token, String(id), 'GET', { fields: 'permalink' });
        const url = typeof permalink === 'string' && URL.parse(permalink);
        if (url?.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(url.hostname) &&
            !url.port && !url.username && !url.password) return url.href;
      } catch {
        // The platform already confirmed the post. Its link is optional.
      }
      return '';
    },
  };
}
