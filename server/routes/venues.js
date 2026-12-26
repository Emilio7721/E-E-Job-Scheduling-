const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { listVenues } = require('../lib/queries');
const events = require('../lib/events');

/* --------------------------------- venues --------------------------------- */

router.get('/api/venues', requireAuth, async (req, res) => {
  res.json({ venues: await listVenues() });
});

router.post('/api/venues', requireAuth, requireAdmin, async (req, res) => {
  const { name, address = '', notes = '', color = '#0ea5e9' } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Venue name is required' });
  const newId = await db.insert('INSERT INTO venues (name, address, notes, color) VALUES (?, ?, ?, ?)', name.trim(), address.trim(), notes.trim(), color);
  events.broadcast('venues', {});
  res.json({ venue: await db.get('SELECT * FROM venues WHERE id = ?', newId) });
});

router.patch('/api/venues/:id', requireAuth, requireAdmin, async (req, res) => {
  const venue = await db.get('SELECT * FROM venues WHERE id = ?', Number(req.params.id));
  if (!venue) return res.status(404).json({ error: 'Venue not found' });
  const { name = venue.name, address = venue.address, notes = venue.notes, color = venue.color } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Venue name is required' });
  await db.run('UPDATE venues SET name = ?, address = ?, notes = ?, color = ? WHERE id = ?', name.trim(), address.trim(), notes.trim(), color, venue.id);
  events.broadcast('venues', {});
  res.json({ ok: true });
});

router.delete('/api/venues/:id', requireAuth, requireAdmin, async (req, res) => {
  await db.run('UPDATE venues SET archived = 1 WHERE id = ?', Number(req.params.id));
  events.broadcast('venues', {});
  res.json({ ok: true });
});

module.exports = router;
