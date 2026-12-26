const crypto = require('node:crypto');
const router = require('express').Router();
const { db, tx } = require('../lib/db');
const { requireAuth } = require('../lib/auth');
const { addDays } = require('../lib/time');
const events = require('../lib/events');

router.get('/api/availability', requireAuth, (req, res) => {
  const { from, to, user_id } = req.query;
  let sql = `
    SELECT u.*, usr.name AS user_name, usr.color AS user_color
    FROM unavailability u JOIN users usr ON usr.id = u.user_id
    WHERE 1=1`;
  const params = [];
  if (req.user.role === 'admin' && user_id) { sql += ' AND u.user_id = ?'; params.push(Number(user_id)); }
  else if (req.user.role !== 'admin') { sql += ' AND u.user_id = ?'; params.push(req.user.id); }
  if (from) { sql += ' AND u.date >= ?'; params.push(from); }
  if (to) { sql += ' AND u.date <= ?'; params.push(to); }
  sql += ' ORDER BY u.date, u.start_min LIMIT 500';
  res.json({ unavailability: db.prepare(sql).all(...params) });
});

router.post('/api/availability', requireAuth, (req, res) => {
  const {
    date, all_day = false, start_min = 540, end_min = 1020,
    note = '', repeat_weeks = 0,
  } = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return res.status(400).json({ error: 'Pick a date' });
  const from = all_day ? 0 : Math.max(0, Math.min(1439, Number(start_min) || 0));
  const to = all_day ? 1440 : Math.max(1, Math.min(1440, Number(end_min) || 0));
  if (!all_day && to <= from) return res.status(400).json({ error: 'End time must be after the start time' });

  const weeks = Math.max(1, Math.min(52, Number(repeat_weeks) || 1));
  const seriesId = weeks > 1 ? crypto.randomUUID() : null;
  const insert = db.prepare(
    'INSERT INTO unavailability (user_id, date, all_day, start_min, end_min, note, series_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );

  const created = [];
  tx(() => {
    for (let i = 0; i < weeks; i++) {
      const info = insert.run(req.user.id, addDays(date, i * 7), all_day ? 1 : 0, from, to, String(note).slice(0, 300), seriesId);
      created.push(Number(info.lastInsertRowid));
    }
  });

  events.broadcast('availability', {});
  res.json({ ok: true, created: created.length });
});

router.delete('/api/availability/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM unavailability WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Not allowed' });
  if (req.query.series === '1' && row.series_id) {
    db.prepare('DELETE FROM unavailability WHERE series_id = ? AND date >= ?').run(row.series_id, row.date);
  } else {
    db.prepare('DELETE FROM unavailability WHERE id = ?').run(row.id);
  }
  events.broadcast('availability', {});
  res.json({ ok: true });
});

module.exports = router;
