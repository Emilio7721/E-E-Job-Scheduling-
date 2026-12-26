const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { SETTINGS, settingsFor } = require('../lib/settings');
const events = require('../lib/events');

router.get('/api/settings', requireAuth, async (req, res) => {
  res.json({ settings: await settingsFor(req.user) });
});

router.put('/api/settings', requireAuth, requireAdmin, async (req, res) => {
  const body = req.body || {};
  const changes = [];
  for (const [key, spec] of Object.entries(SETTINGS)) {
    if (!(key in body)) continue;
    const value = String(body[key] ?? '').trim().slice(0, 300);
    if (value && spec.ok && !spec.ok(value)) return res.status(400).json({ error: spec.error });
    changes.push([key, value]);
  }
  await db.insertMany('settings', ['key', 'value'], changes, 'ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  events.broadcast('settings', {});
  res.json({ settings: await settingsFor(req.user) });
});

module.exports = router;
