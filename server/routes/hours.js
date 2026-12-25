const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { notify, adminIds } = require('../lib/notify');
const { fmtShiftTime } = require('../lib/time');
const events = require('../lib/events');

/* ------------------------------ hours requests ------------------------------ */

const HOUR_REQ_QUERY = `
  SELECT h.*, u.name AS user_name, u.color AS user_color,
         v.name AS venue_name, r.name AS role_name
  FROM hour_requests h
  JOIN users u ON u.id = h.user_id
  LEFT JOIN venues v ON v.id = h.venue_id
  LEFT JOIN roles r ON r.id = h.role_id
`;

router.get('/api/hour-requests', requireAuth, (req, res) => {
  const requests = req.user.role === 'admin'
    ? db.prepare(HOUR_REQ_QUERY + ' ORDER BY h.id DESC LIMIT 200').all()
    : db.prepare(HOUR_REQ_QUERY + ' WHERE h.user_id = ? ORDER BY h.id DESC LIMIT 200').all(req.user.id);
  res.json({ requests });
});

router.post('/api/hour-requests', requireAuth, (req, res) => {
  const { venue_id = null, role_id = null, starts_at, ends_at, note = '' } = req.body || {};
  if (!starts_at || !ends_at || new Date(ends_at) <= new Date(starts_at)) {
    return res.status(400).json({ error: 'Valid start and end times are required' });
  }
  const info = db.prepare(
    'INSERT INTO hour_requests (user_id, venue_id, role_id, starts_at, ends_at, note) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(req.user.id, venue_id || null, role_id || null, starts_at, ends_at, String(note).slice(0, 500));
  events.broadcast('hours', {});
  const request = db.prepare(HOUR_REQ_QUERY + ' WHERE h.id = ?').get(Number(info.lastInsertRowid));
  const hours = ((new Date(ends_at) - new Date(starts_at)) / 3600000).toFixed(1);
  notify(adminIds(req.user.id), {
    title: `Hours request from ${req.user.name}`,
    body: `${hours}h · ${fmtShiftTime(starts_at)}${request.venue_name ? ' @ ' + request.venue_name : ''}${request.role_name ? ' · ' + request.role_name : ''}`,
    url: '/#/hours',
    category: 'admin',
  });
  res.json({ request });
});

router.post('/api/hour-requests/:id/decide', requireAuth, requireAdmin, (req, res) => {
  const { status } = req.body || {};
  if (!['approved', 'denied'].includes(status)) return res.status(400).json({ error: 'Invalid decision' });
  const request = db.prepare(HOUR_REQ_QUERY + ' WHERE h.id = ?').get(Number(req.params.id));
  if (!request) return res.status(404).json({ error: 'Request not found' });
  if (request.status !== 'pending') return res.status(400).json({ error: 'Request already decided' });
  db.prepare('UPDATE hour_requests SET status = ?, decided_by = ? WHERE id = ?').run(status, req.user.id, request.id);

  // Approval writes the hours straight into the timesheet, pre-approved.
  if (status === 'approved') {
    const label = [request.role_name, request.venue_name].filter(Boolean).join(' @ ');
    db.prepare('INSERT INTO time_entries (user_id, clock_in, clock_out, note, approved) VALUES (?, ?, ?, ?, 1)')
      .run(request.user_id, request.starts_at, request.ends_at, label || 'requested hours');
    events.broadcast('time', {});
  }
  events.broadcast('hours', {});
  notify([request.user_id].filter((id) => id !== req.user.id), {
    title: `Hours ${status}`,
    body: `${fmtShiftTime(request.starts_at)}${request.venue_name ? ' @ ' + request.venue_name : ''}`,
    url: '/#/hours',
    category: 'hours',
  });
  res.json({ ok: true });
});

router.delete('/api/hour-requests/:id', requireAuth, (req, res) => {
  const request = db.prepare('SELECT * FROM hour_requests WHERE id = ?').get(Number(req.params.id));
  if (!request) return res.status(404).json({ error: 'Request not found' });
  if (request.user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Not allowed' });
  if (request.status !== 'pending') return res.status(400).json({ error: 'Only pending requests can be withdrawn' });
  db.prepare('DELETE FROM hour_requests WHERE id = ?').run(request.id);
  events.broadcast('hours', {});
  res.json({ ok: true });
});

module.exports = router;
