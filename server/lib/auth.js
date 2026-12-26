const crypto = require('node:crypto');
const { db } = require('./db');

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

function sign(payload) {
  if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET is missing');
  return crypto.createHmac('sha256', process.env.SESSION_SECRET).update(payload).digest('base64url');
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
async function requireAuth(req, res, next) {
  const userId = verifyToken(tokenFromReq(req));
  if (!userId) return res.status(401).json({ error: 'Not signed in' });
  const user = await db.get('SELECT id, name, email, phone, role, position_id, color FROM users WHERE id = ?', userId);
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
// minutes locks that address out. Every try is counted before it is checked —
// so a flood of them at once gets no further — and a right one is given back,
// so a busy kiosk or a whole crew on one venue's wifi never trips it.
const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 15;
function clientIp(req) {
  const ip = req.headers['cf-connecting-ip'] || '?'; // set by Cloudflare itself, whatever the visitor sent
  // One phone or office holds a whole block of the longer (IPv6) addresses.
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}
async function pinLockedOut(req, res) {
  // Takes one of the places left, or none when they are all taken: being turned
  // away is not a wrong guess. The second try is for a crew signing in at the
  // same moment, whose places free up as soon as their PINs are accepted.
  for (const wait of [0, 600]) {
    if (wait) await new Promise((resolve) => { setTimeout(resolve, wait); });
    const now = Date.now();
    const place = await db.get(`
      INSERT INTO pin_failures AS f (ip, n, started_ms) VALUES (?, 1, ?)
      ON CONFLICT (ip) DO UPDATE SET
        n = CASE WHEN f.started_ms < ? THEN 1 ELSE f.n + 1 END,
        started_ms = CASE WHEN f.started_ms < ? THEN excluded.started_ms ELSE f.started_ms END
      WHERE f.n < ? OR f.started_ms < ?
      RETURNING n
    `, clientIp(req), now, now - WINDOW_MS, now - WINDOW_MS, MAX_FAILURES, now - WINDOW_MS);
    if (place) return false;
  }
  res.status(429).json({ error: 'Too many attempts — wait a few minutes' });
  return true;
}
const pinAccepted = (req) => db.run('UPDATE pin_failures SET n = n - 1 WHERE ip = ? AND n > 0', clientIp(req));
const forgetOldFailures = () => db.run('DELETE FROM pin_failures WHERE started_ms < ?', Date.now() - WINDOW_MS);

// Re-checks the signed-in person's own PIN before something sensitive. Sends
// the error itself and returns false when it does not match.
async function confirmPin(req, res) {
  if (await pinLockedOut(req, res)) return false;
  const { pin } = await db.get('SELECT pin FROM users WHERE id = ?', req.user.id);
  if (String(req.body?.pin || '') === pin) { await pinAccepted(req); return true; }
  res.status(403).json({ error: 'Incorrect PIN' });
  return false;
}
const requirePin = async (req, res, next) => { if (await confirmPin(req, res)) next(); };

module.exports = {
  issueToken, verifyToken, tokenFromReq, requireAuth, requireAdmin,
  setAuthCookie, pinLockedOut, pinAccepted, confirmPin, requirePin, forgetOldFailures,
};
