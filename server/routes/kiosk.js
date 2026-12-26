const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin, setAuthCookie, pinLockedOut, pinFailed } = require('../lib/auth');
const { TIME_ENTRY_QUERY } = require('../lib/time');
const events = require('../lib/events');

/* ---------------------------------- kiosk ----------------------------------- */

// Arm (or verify to disarm) kiosk mode: only an admin PIN unlocks it.
// On success the device's session becomes that admin's, so punches authorize.
router.post('/api/kiosk/arm', (req, res) => {
  if (pinLockedOut(req, res)) return;
  const pin = String(req.body?.pin || '');
  const user = /^\d{5}$/.test(pin)
    ? db.prepare(`SELECT * FROM users WHERE pin = ? AND role = 'admin'`).get(pin)
    : null;
  if (!user) {
    pinFailed(req);
    return res.status(403).json({ error: 'Admin PIN required' });
  }
  setAuthCookie(req, res, user.id);
  res.json({ ok: true, name: user.name });
});

// Look up a PIN at the kiosk: who it is, whether they're clocked in, and
// their scheduled job right now (used to prefill venue and sub-job).
router.post('/api/kiosk/status', requireAuth, requireAdmin, (req, res) => {
  const pin = String(req.body?.pin || '');
  if (!/^\d{5}$/.test(pin)) return res.status(400).json({ error: 'Enter a 5-digit PIN' });
  const user = db.prepare('SELECT id, name, role FROM users WHERE pin = ?').get(pin);
  if (!user) return res.status(404).json({ error: 'PIN not recognized' });
  const entry = db.prepare(TIME_ENTRY_QUERY + ' WHERE t.user_id = ? AND t.clock_out IS NULL').get(user.id) || null;
  const now = Date.now();
  const shift = db.prepare(`
    SELECT s.id, s.venue_id, s.role_id, v.name AS venue_name, r.name AS role_name
    FROM shifts s
    JOIN shift_assignees a ON a.shift_id = s.id
    LEFT JOIN venues v ON v.id = s.venue_id
    LEFT JOIN roles r ON r.id = s.role_id
    WHERE a.user_id = ? AND s.starts_at < ? AND s.ends_at > ?
    ORDER BY s.starts_at LIMIT 1
  `).get(user.id, new Date(now + 12 * 3600000).toISOString(), new Date(now - 12 * 3600000).toISOString()) || null;
  res.json({ user, entry, shift });
});

// A shared device (armed by an admin) where workers punch in/out by PIN.
router.post('/api/kiosk/punch', requireAuth, requireAdmin, (req, res) => {
  const pin = String(req.body?.pin || '');
  if (!/^\d{5}$/.test(pin)) return res.status(400).json({ error: 'Enter a 5-digit PIN' });
  const user = db.prepare('SELECT id, name FROM users WHERE pin = ?').get(pin);
  if (!user) return res.status(404).json({ error: 'PIN not recognized' });
  const { lat = null, lng = null, venue_id = null, role_id = null, shift_id = null, mileage = null, note = '' } = req.body || {};

  const open = db.prepare('SELECT * FROM time_entries WHERE user_id = ? AND clock_out IS NULL').get(user.id);
  const now = new Date().toISOString();
  let action;
  if (open) {
    db.prepare(`UPDATE time_entries SET clock_out = ?, out_lat = ?, out_lng = ?,
        venue_id = COALESCE(?, venue_id), role_id = COALESCE(?, role_id),
        mileage = COALESCE(?, mileage),
        note = CASE WHEN ? != '' THEN ? ELSE note END
      WHERE id = ?`)
      .run(now, lat, lng, venue_id || null, role_id || null,
        mileage != null ? Math.max(0, Number(mileage) || 0) : null,
        String(note || '').slice(0, 500), String(note || '').slice(0, 500), open.id);
    action = 'out';
  } else {
    db.prepare(`INSERT INTO time_entries (user_id, shift_id, venue_id, role_id, clock_in, in_lat, in_lng, note) VALUES (?, ?, ?, ?, ?, ?, ?, 'kiosk')`)
      .run(user.id, shift_id || null, venue_id || null, role_id || null, now, lat, lng);
    action = 'in';
  }
  events.broadcast('time', {});
  res.json({ name: user.name, action, at: now });
});

module.exports = router;
