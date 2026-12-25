const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { savePhoto, sendStored } = require('../lib/uploads');
const { listAttire } = require('../lib/queries');
const events = require('../lib/events');

/* ---------------------------------- attire ---------------------------------- */

router.get('/api/attire', requireAuth, (req, res) => {
  res.json({ attire: listAttire() });
});

router.post('/api/attire', requireAuth, requireAdmin, async (req, res) => {
  const { name, description = '', color = '#a8862c', photo = null } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Attire name is required' });
  const photoPath = await savePhoto(photo, 'attire', res);
  if (photoPath === false) return;
  const info = db.prepare('INSERT INTO attire (name, description, color, photo_path) VALUES (?, ?, ?, ?)')
    .run(name.trim(), String(description).trim().slice(0, 500), color, photoPath);
  events.broadcast('attire', {});
  res.json({ attire: db.prepare('SELECT * FROM attire WHERE id = ?').get(Number(info.lastInsertRowid)) });
});

router.patch('/api/attire/:id', requireAuth, requireAdmin, async (req, res) => {
  const item = db.prepare('SELECT * FROM attire WHERE id = ?').get(Number(req.params.id));
  if (!item) return res.status(404).json({ error: 'Attire not found' });
  const { name = item.name, description = item.description, color = item.color, photo } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Attire name is required' });
  let photoPath = item.photo_path;
  if (photo !== undefined) {
    const saved = await savePhoto(photo, 'attire', res);
    if (saved === false) return;
    photoPath = saved;
  }
  db.prepare('UPDATE attire SET name = ?, description = ?, color = ?, photo_path = ? WHERE id = ?')
    .run(name.trim(), String(description).trim().slice(0, 500), color, photoPath, item.id);
  events.broadcast('attire', {});
  res.json({ ok: true });
});

router.delete('/api/attire/:id', requireAuth, requireAdmin, (req, res) => {
  db.prepare('UPDATE attire SET archived = 1 WHERE id = ?').run(Number(req.params.id));
  events.broadcast('attire', {});
  res.json({ ok: true });
});

router.get('/api/attire/:id/photo', requireAuth, (req, res) => {
  const item = db.prepare('SELECT photo_path FROM attire WHERE id = ?').get(Number(req.params.id));
  if (!sendStored(res, item?.photo_path, 'image/jpeg', { 'Cache-Control': 'private, max-age=86400' })) res.status(404).end();
});

module.exports = router;
