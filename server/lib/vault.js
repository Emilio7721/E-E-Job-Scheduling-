const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('./db');

/* Bank account numbers are encrypted before they reach the database.
   Set PAYROLL_KEY in the server's environment so the key lives apart from the
   data: then a copied database or volume backup reveals nothing. Without it a
   key file is made next to the database, which still keeps numbers out of
   app.db itself but not out of a copy of the whole folder. */

const KEY_FILE = path.join(DATA_DIR, 'payroll.key');
const keys = [];
const add = (secret) => {
  const key = crypto.scryptSync(secret, 'ee-payroll-v1', 32);
  keys.push({ id: crypto.createHash('sha256').update(key).digest('hex').slice(0, 8), key });
};
const fromEnv = (process.env.PAYROLL_KEY || '').trim();
if (fromEnv) add(fromEnv);
else if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
// Kept readable after moving to PAYROLL_KEY, so earlier accounts still open.
if (fs.existsSync(KEY_FILE)) add(fs.readFileSync(KEY_FILE, 'utf8').trim());

function encrypt(text) {
  const { id, key } = keys[0];
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [id, iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

function decrypt(sealed) {
  const [id, iv, tag, data] = sealed.split('.');
  const hit = keys.find((k) => k.id === id);
  if (!hit) throw new Error('Bank details were saved under a different PAYROLL_KEY');
  const d = crypto.createDecipheriv('aes-256-gcm', hit.key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return d.update(Buffer.from(data, 'base64'), undefined, 'utf8') + d.final('utf8');
}

module.exports = { encrypt, decrypt, keyInEnv: !!fromEnv };
