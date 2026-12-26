const router = require('express').Router();
const { db, tx } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { SETTINGS, settingsFor } = require('../lib/settings');
const events = require('../lib/events');

router.get('/api/settings', requireAuth, (req, res) => {
  res.json({ settings: settingsFor(req.user) });
});

router.put('/api/settings', requireAuth, requireAdmin, (req, res) => {
  const body = req.body || {};
  const changes = [];
  for (const [key, spec] of Object.entries(SETTINGS)) {
    if (!(key in body)) continue;
    const value = String(body[key] ?? '').trim().slice(0, 300);
    if (value && spec.ok && !spec.ok(value)) return res.status(400).json({ error: spec.error });
    changes.push([key, value]);
  }
  const save = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  tx(() => { for (const change of changes) save.run(...change); });
  events.broadcast('settings', {});
  res.json({ settings: settingsFor(req.user) });
});

module.exports = router;
