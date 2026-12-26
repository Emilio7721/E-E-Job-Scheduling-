const crypto = require('node:crypto');
const router = require('express').Router();
const QRCode = require('qrcode');
const { db } = require('../lib/db');
const { requireAuth } = require('../lib/auth');
const { getSettings } = require('../lib/settings');
const { todayLocal, addDays } = require('../lib/time');
const { tipPage } = require('../lib/tip-page');

/* Guests tip a team member directly on Venmo. The app only hands out the link:
   it never holds the money, and Venmo offers no way to ask whether a personal
   payment went through — so what someone received is what they log themselves. */

const tipsOn = async () => (await getSettings()).tips_enabled === '1';
const firstName = (name) => name.trim().split(/\s+/)[0] || 'Team member';
const EVENT_LINK_DAYS = 3; // a job's QR code stops working this long after it ends

// Accepts "@name", "name" or a pasted profile link.
function cleanHandle(raw) {
  const s = String(raw || '').trim().replace(/^https?:\/\/(www\.|account\.)?venmo\.com\/(u\/)?/i, '').replace(/^@/, '').replace(/[/?#].*$/, '');
  return /^[A-Za-z0-9_-]{5,30}$/.test(s) ? s : null;
}

async function linkFor(column, id) { // `column` is one of two constants, never input
  const find = () => db.get(`SELECT token FROM tip_links WHERE ${column} = ?`, id);
  const row = await find();
  if (row) return row.token;
  await db.run(`INSERT INTO tip_links (token, ${column}) VALUES (?, ?) ON CONFLICT DO NOTHING`, crypto.randomBytes(9).toString('base64url'), id);
  return (await find()).token;
}

async function shareable(req, token) {
  const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const url = `${base}/t/${token}`;
  return { url, qr: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) };
}

router.get('/api/tips', requireAuth, async (req, res) => {
  const profile = await db.get('SELECT venmo, enabled FROM tip_profiles WHERE user_id = ?', req.user.id) || null;
  const log = await db.all('SELECT id, date, cents, note FROM tip_log WHERE user_id = ? ORDER BY date DESC, id DESC LIMIT 100', req.user.id);
  const on = await tipsOn();
  res.json({ on, profile, log, link: on && profile?.enabled ? await shareable(req, await linkFor('user_id', req.user.id)) : null });
});

router.put('/api/tips/profile', requireAuth, async (req, res) => {
  const venmo = cleanHandle(req.body?.venmo);
  if (!venmo) return res.status(400).json({ error: 'That does not look like a Venmo username' });
  await db.run(`
    INSERT INTO tip_profiles (user_id, venmo, enabled) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET venmo = excluded.venmo, enabled = excluded.enabled, updated_at = utc_now()
  `, req.user.id, venmo, req.body.enabled === false ? 0 : 1);
  res.json({ ok: true });
});

router.post('/api/tips/log', requireAuth, async (req, res) => {
  const { date, cents, note = '' } = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || date > addDays(todayLocal(), 1)) return res.status(400).json({ error: 'Pick the day you got the tip' });
  if (!Number.isInteger(cents) || cents <= 0 || cents > 10_000_00) return res.status(400).json({ error: 'Enter the amount' });
  if (await paidOut(req.user.id, date)) return res.status(400).json({ error: 'The paystub for that day was already issued — tell the office about this tip' });
  await db.run('INSERT INTO tip_log (user_id, date, cents, note) VALUES (?, ?, ?, ?)', req.user.id, date, cents, String(note).trim().slice(0, 200));
  res.json({ ok: true });
});

router.delete('/api/tips/log/:id', requireAuth, async (req, res) => {
  const row = await db.get('SELECT * FROM tip_log WHERE id = ? AND user_id = ?', Number(req.params.id), req.user.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (await paidOut(req.user.id, row.date)) return res.status(400).json({ error: 'That tip is already on an issued paystub' });
  await db.run('DELETE FROM tip_log WHERE id = ?', row.id);
  res.json({ ok: true });
});

async function paidOut(userId, date) {
  return !!await db.get(`
    SELECT 1 FROM pay_stubs s JOIN pay_runs r ON r.id = s.run_id
    WHERE s.user_id = ? AND r.status = 'final' AND r.period_start <= ? AND r.period_end >= ?
  `, userId, date, date);
}

const CREW_QUERY = `
  SELECT u.name, u.color, t.venmo FROM shift_assignees a
  JOIN users u ON u.id = a.user_id JOIN tip_profiles t ON t.user_id = u.id AND t.enabled = 1
  WHERE a.shift_id = ? AND a.status = 'accepted' ORDER BY u.name`;

// One QR code for a whole job — for the bar or the guest book table. Anyone on
// the crew can put it up, as can an admin.
router.get('/api/shifts/:id/tip-link', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const onIt = await db.get('SELECT 1 FROM shift_assignees WHERE shift_id = ? AND user_id = ?', id, req.user.id);
  if (!await tipsOn() || !await db.get('SELECT 1 FROM shifts WHERE id = ?', id) || (!onIt && req.user.role !== 'admin')) return res.json({ link: null });
  res.json({ link: await shareable(req, await linkFor('shift_id', id)), crew: (await db.all(CREW_QUERY, id)).length });
});

/* The public page. Everything on it is chosen by the people on it: a first name
   and the Venmo username they typed in. */
router.get('/t/:token', async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const link = await tipsOn() ? await db.get('SELECT * FROM tip_links WHERE token = ?', req.params.token) : null;
  let people = [];
  let title = 'Thank you!';
  let note = 'Tip — thank you!';
  if (link?.user_id) {
    people = await db.all(`
      SELECT u.name, u.color, t.venmo FROM users u JOIN tip_profiles t ON t.user_id = u.id AND t.enabled = 1 WHERE u.id = ?
    `, link.user_id);
    if (people.length) title = `Tip ${firstName(people[0].name)}`;
  } else if (link?.shift_id) {
    const shift = await db.get('SELECT title, ends_at FROM shifts WHERE id = ?', link.shift_id);
    if (Date.now() < new Date(shift.ends_at).getTime() + EVENT_LINK_DAYS * 86400000) {
      people = await db.all(CREW_QUERY, link.shift_id);
      title = 'Tip the team';
    }
  }
  people = people.map((p) => ({ ...p, name: firstName(p.name) }));
  res.status(people.length ? 200 : 404).type('html').send(tipPage({
    title: people.length ? title : 'Tipping is closed',
    message: people.length ? 'Thanks for having us today.' : 'This tip link is not active. Thank you for the thought!',
    people, note,
  }));
});

module.exports = router;
