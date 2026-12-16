const pngPrefix = Buffer.from('89504e470d0a1a0a', 'hex');
const jpegFrames = new Set([0xc0, 0xc1, 0xc2]);
export const imageLimit = 4 * 1024 * 1024;
export const imageTypes = ['image/jpeg', 'image/png'];

function jpegDimensions(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return;
  for (let i = 2; i + 8 < bytes.length && bytes[i] === 0xff;) {
    const marker = bytes[++i];
    if (marker === 0xff) continue;
    if (marker === 0xda || marker === 0xd9) return;
    const length = bytes.readUInt16BE(i + 1);
    if (length < 2 || i + length >= bytes.length) return;
    if (jpegFrames.has(marker) && length >= 8) {
      return { width: bytes.readUInt16BE(i + 6), height: bytes.readUInt16BE(i + 4) };
    }
    i += length + 1;
  }
}

export function imageInfo(bytes, type) {
  let size;
  if (type === 'image/png' && bytes.length >= 45 && bytes.subarray(0, 8).equals(pngPrefix) &&
    bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR' &&
    bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND') {
    size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  } else if (type === 'image/jpeg') size = jpegDimensions(bytes);
  if (!size?.width || !size.height) return null;
  return {
    ...size,
    supported: size.width + size.height <= 10000 && Math.max(size.width, size.height) / Math.min(size.width, size.height) <= 20,
  };
}

export function postImages(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS post_images (
    post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE, type TEXT NOT NULL, bytes BLOB NOT NULL
  )`);
  const get = db.prepare('SELECT type, bytes FROM post_images WHERE post_id = ?');
  const save = db.prepare(`INSERT INTO post_images VALUES (?, ?, ?)
    ON CONFLICT(post_id) DO UPDATE SET type=excluded.type, bytes=excluded.bytes`);
  const remove = db.prepare('DELETE FROM post_images WHERE post_id = ?');
  return { get: (id) => get.get(id), save: (id, type, bytes) => save.run(id, type, bytes), remove: (id) => remove.run(id) };
}
