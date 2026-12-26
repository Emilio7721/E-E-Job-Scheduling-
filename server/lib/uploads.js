const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { UPLOAD_DIR } = require('./db');

const PNG_MAGIC = '89504e470d0a1a0a';

function decodeDataUrl(data) {
  const s = String(data || '');
  return Buffer.from(s.slice(s.indexOf(',') + 1), 'base64');
}

function uploadPath(prefix, ext = '') {
  return path.join(UPLOAD_DIR, `${prefix}${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`);
}

// Accepts a data-URL photo, returns the stored path, null to clear, or false
// after already sending an error response.
async function savePhoto(photo, prefix, res) {
  if (!photo) return null;
  const bytes = decodeDataUrl(photo);
  const fail = (error) => { res.status(400).json({ error }); return false; };
  if (bytes.length > 4 * 1024 * 1024) return fail('Photos must be under 4 MB');
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if (!isJpeg && bytes.subarray(0, 8).toString('hex') !== PNG_MAGIC) return fail('Photos must be JPG or PNG');
  const out = uploadPath(`${prefix}-`);
  await fs.promises.writeFile(out, bytes);
  return out;
}

// Streams a stored file without holding it in memory. `false` when it is gone.
function sendStored(res, file, type, headers = {}) {
  if (!file || !fs.existsSync(file)) return false;
  res.set({ 'Content-Type': type, 'Content-Length': fs.statSync(file).size, ...headers });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}

module.exports = { PNG_MAGIC, decodeDataUrl, uploadPath, savePhoto, sendStored };
