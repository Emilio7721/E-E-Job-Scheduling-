const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR } = require('./db');

const SECRET_FILE = path.join(DATA_DIR, 'secret.key');
if (!fs.existsSync(SECRET_FILE)) {
  fs.writeFileSync(SECRET_FILE, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
}
const SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim();

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

function sign(payload) {
  return crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}

function issueToken(userId) {
  const expires = Date.now() + TOKEN_TTL_MS;
  const payload = `${userId}.${expires}`;
  return `${payload}.${sign(payload)}`;
}

function verifyToken(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [userId, expires, sig] = parts;
  const payload = `${userId}.${expires}`;
  const expected = sign(payload);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  if (Number(expires) < Date.now()) return null;
  return Number(userId);
}

function tokenFromReq(req) {
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/(?:^|;\s*)ee_token=([^;]+)/);
  if (match) return match[1];
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  return null;
}

// Express middleware: attaches req.user or sends 401.
function requireAuth(req, res, next) {
  const userId = verifyToken(tokenFromReq(req));
  if (!userId) return res.status(401).json({ error: 'Not signed in' });
  const user = db.prepare('SELECT id, name, email, phone, role, position_id, color FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
}

// The cookie is marked Secure whenever the request came in over HTTPS, which is
// every real deployment; plain http://localhost still works for development.
function setAuthCookie(req, res, userId) {
  res.setHeader('Set-Cookie',
    `ee_token=${issueToken(userId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${req.secure ? '; Secure' : ''}`);
}

// Brute-force protection for everything a PIN unlocks: 15 wrong PINs in five
// minutes locks that address out. Only failures count, so a busy kiosk or a
// whole crew signing in from one venue's wifi never trips it.
const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 15;
const failures = new Map();
function clientIp(req) {
  // Railway puts the real address here and overwrites anything the client sent.
  if (process.env.RAILWAY_ENVIRONMENT && req.headers['x-real-ip']) return req.headers['x-real-ip'];
  return req.ip || '?';
}
function pinLockedOut(req, res) {
  const f = failures.get(clientIp(req));
  if (!f || Date.now() - f.ts > WINDOW_MS || f.n < MAX_FAILURES) return false;
  res.status(429).json({ error: 'Too many attempts — wait a few minutes' });
  return true;
}
function pinFailed(req) {
  const ip = clientIp(req);
  const f = failures.get(ip);
  if (!f || Date.now() - f.ts > WINDOW_MS) failures.set(ip, { n: 1, ts: Date.now() });
  else f.n++;
}
setInterval(() => {
  for (const [ip, f] of failures) if (Date.now() - f.ts > WINDOW_MS) failures.delete(ip);
}, WINDOW_MS).unref();

// Re-checks the signed-in person's own PIN before something sensitive. Sends
// the error itself and returns false when it does not match.
function confirmPin(req, res) {
  if (pinLockedOut(req, res)) return false;
  const { pin } = db.prepare('SELECT pin FROM users WHERE id = ?').get(req.user.id);
  if (String(req.body?.pin || '') === pin) return true;
  pinFailed(req);
  res.status(403).json({ error: 'Incorrect PIN' });
  return false;
}

module.exports = {
  issueToken, verifyToken, tokenFromReq, requireAuth, requireAdmin,
  setAuthCookie, pinLockedOut, pinFailed, confirmPin,
};
