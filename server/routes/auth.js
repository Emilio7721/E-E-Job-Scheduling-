const crypto = require('node:crypto');
const router = require('express').Router();
const { db, newPin } = require('../lib/db');
const { requireAuth, setAuthCookie, pinLockedOut, pinFailed } = require('../lib/auth');
const { NOTIF_CATEGORIES, notifPrefs } = require('../lib/notify');
const { payrollMatchFor } = require('../lib/names');
const push = require('../lib/push');
const events = require('../lib/events');

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, color: u.color };
}

/* ---------------------------------- auth ---------------------------------- */

router.post('/api/auth/register', (req, res) => {
  const { name, phone } = req.body || {};
  const digits = String(phone || '').replace(/\D/g, '');
  if (!name?.trim() || digits.length < 7 || digits.length > 15) {
    return res.status(400).json({ error: 'Your name and a valid phone number are required' });
  }
  if (db.prepare('SELECT 1 FROM users WHERE phone = ?').get(digits)) {
    return res.status(409).json({ error: 'That number is already registered — sign in with your PIN' });
  }

  // First account becomes the admin/owner of the workspace.
  const isFirst = db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
  const colors = ['#a8862c', '#0ea5e9', '#059669', '#d97706', '#dc2626', '#7c3aed', '#db2777'];
  const color = colors[crypto.randomInt(colors.length)];
  const pin = newPin();
  const info = db.prepare('INSERT INTO users (name, email, pass_hash, role, color, pin, phone) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(name.trim(), `p${digits}@ee.local`, '-', isFirst ? 'admin' : 'member', color, pin, digits);
  const userId = Number(info.lastInsertRowid);

  const general = db.prepare(`SELECT id FROM channels WHERE kind = 'group' AND name = 'General'`).get();
  db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id) VALUES (?, ?)').run(general.id, userId);
  const match = payrollMatchFor(userId, name.trim());

  setAuthCookie(req, res, userId);
  res.json({
    user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId)),
    pin,
    payroll_match: match ? { display_name: match.display_name } : null,
  });
});

// Sign in with a 5-digit PIN.
router.post('/api/auth/login', (req, res) => {
  if (pinLockedOut(req, res)) return;
  const pin = String(req.body?.pin || '');
  const user = /^\d{5}$/.test(pin) ? db.prepare('SELECT * FROM users WHERE pin = ?').get(pin) : null;
  if (!user) {
    pinFailed(req);
    return res.status(401).json({ error: 'PIN not recognized' });
  }
  setAuthCookie(req, res, user.id);
  res.json({ user: publicUser(user) });
});

router.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'ee_token=; Path=/; HttpOnly; Max-Age=0');
  res.json({ ok: true });
});

router.get('/api/me/notification-prefs', requireAuth, (req, res) => {
  res.json({ categories: NOTIF_CATEGORIES, prefs: notifPrefs(req.user.id) });
});

router.put('/api/me/notification-prefs', requireAuth, (req, res) => {
  const incoming = req.body?.prefs || {};
  const prefs = notifPrefs(req.user.id);
  for (const key of Object.keys(NOTIF_CATEGORIES)) {
    if (key in incoming) prefs[key] = !!incoming[key];
  }
  db.prepare('UPDATE users SET notif_prefs = ? WHERE id = ?').run(JSON.stringify(prefs), req.user.id);
  res.json({ prefs });
});

router.get('/api/me', requireAuth, (req, res) => {
  const { pin } = db.prepare('SELECT pin FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: { ...req.user, pin }, vapidPublicKey: push.publicKey, nativePush: push.nativeReady });
});

// The signed-in user accepts (or rejects) the payroll record we matched them to.
router.post('/api/me/payroll-match', requireAuth, (req, res) => {
  const me = db.prepare('SELECT id, name, worker_id FROM users WHERE id = ?').get(req.user.id);
  if (me.worker_id) return res.json({ ok: true, worker_id: me.worker_id });
  if (!req.body?.confirm) return res.json({ ok: true, worker_id: null });
  const match = payrollMatchFor(me.id, me.name);
  if (!match) return res.status(404).json({ error: 'No payroll record matches your name' });
  db.prepare('UPDATE users SET worker_id = ? WHERE id = ?').run(match.worker_id, me.id);
  events.broadcast('users', {});
  res.json({ ok: true, worker_id: match.worker_id });
});

module.exports = router;
