const crypto = require('node:crypto');

/* Uploaded and signed documents live in a private Supabase Storage bucket.
   Phones never talk to it: every file goes through a route that checks who is
   asking. The database holds only each file's name. */

const BUCKET = 'documents';
const PNG_MAGIC = '89504e470d0a1a0a';

function storage(method, name, body, type) {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!process.env.SUPABASE_URL || !key) throw new Error('File storage is not set up: SUPABASE_URL and SUPABASE_SECRET_KEY are missing');
  return fetch(`${process.env.SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/${BUCKET}/${encodeURIComponent(name)}`, {
    method, body,
    headers: { apikey: key, Authorization: `Bearer ${key}`, ...(type && { 'Content-Type': type, 'x-upsert': 'true' }) },
    signal: AbortSignal.timeout(30000),
  });
}

async function saveFile(name, bytes, type) {
  const res = await storage('POST', name, bytes, type);
  if (!res.ok) throw new Error(`Saving a file failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return name;
}

// The file's bytes, or null when it is gone.
async function readFile(name) {
  if (!name) return null;
  const res = await storage('GET', name);
  if (res.ok) return Buffer.from(await res.arrayBuffer());
  const text = await res.text();
  if (res.status === 404 || /not.?found/i.test(text)) return null; // Storage answers 400 for a missing file
  throw new Error(`Reading a file failed (${res.status}): ${text.slice(0, 200)}`);
}

function decodeDataUrl(data) {
  const s = String(data || '');
  return Buffer.from(s.slice(s.indexOf(',') + 1), 'base64');
}

const uploadName = (prefix, ext = '') => `${prefix}${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;

// Accepts a data-URL photo, returns the stored name, null to clear, or false
// after already sending an error response.
async function savePhoto(photo, prefix, res) {
  if (!photo) return null;
  const bytes = decodeDataUrl(photo);
  const fail = (error) => { res.status(400).json({ error }); return false; };
  if (bytes.length > 4 * 1024 * 1024) return fail('Photos must be under 4 MB');
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if (!isJpeg && bytes.subarray(0, 8).toString('hex') !== PNG_MAGIC) return fail('Photos must be JPG or PNG');
  return saveFile(uploadName(`${prefix}-`), bytes, isJpeg ? 'image/jpeg' : 'image/png');
}

// Sends a stored file. `false` when it is gone.
async function sendStored(res, name, type, headers = {}) {
  const bytes = await readFile(name);
  if (!bytes) return false;
  res.set({ 'Content-Type': type, 'Content-Length': bytes.length, ...headers }).end(bytes);
  return true;
}

module.exports = { PNG_MAGIC, decodeDataUrl, uploadName, saveFile, readFile, savePhoto, sendStored };
