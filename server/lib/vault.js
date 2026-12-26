const crypto = require('node:crypto');

/* Bank account numbers are encrypted before they reach the database. The key
   is a secret of the app itself, not of the database, so a copy of the data
   reveals nothing. PAYROLL_AES_KEY is 64 hex characters. If it is ever
   replaced, the old one goes in PAYROLL_AES_KEY_OLD so earlier accounts open. */

const idOf = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
let cached = null;
function keys() {
  if (!cached) {
    const found = [process.env.PAYROLL_AES_KEY, process.env.PAYROLL_AES_KEY_OLD]
      .map((v) => (v || '').trim()).filter((v) => /^[0-9a-f]{64}$/i.test(v)).map((v) => Buffer.from(v, 'hex'));
    if (!found.length) throw new Error('PAYROLL_AES_KEY is missing or is not 64 hex characters');
    cached = found.map((key) => ({ id: idOf(key), key }));
  }
  return cached;
}

function encrypt(text) {
  const { id, key } = keys()[0];
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [id, iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

function decrypt(sealed) {
  const [id, iv, tag, data] = sealed.split('.');
  const hit = keys().find((k) => k.id === id);
  if (!hit) throw new Error('Bank details were saved under a different PAYROLL_AES_KEY');
  const d = crypto.createDecipheriv('aes-256-gcm', hit.key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return d.update(Buffer.from(data, 'base64'), undefined, 'utf8') + d.final('utf8');
}

module.exports = { encrypt, decrypt };
