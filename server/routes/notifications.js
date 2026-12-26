const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { notify } = require('../lib/notify');
const { listNotifications } = require('../lib/queries');
const push = require('../lib/push');

/* ------------------------------ notifications ------------------------------ */

router.get('/api/notifications', requireAuth, (req, res) => {
  res.json({ notifications: listNotifications(req.user.id) });
});

router.post('/api/notifications/read', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

router.delete('/api/notifications/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
  res.json({ ok: true });
});

router.delete('/api/notifications', requireAuth, (req, res) => {
  db.prepare('DELETE FROM notifications WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

/* ---------------------------------- push ----------------------------------- */

router.post('/api/push/subscribe', requireAuth, (req, res) => {
  const { endpoint, keys } = req.body || {};
  if (!endpoint || !keys?.p256dh || !keys?.auth) return res.status(400).json({ error: 'Invalid subscription' });
  db.prepare(`
    INSERT INTO push_subs (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth
  `).run(req.user.id, endpoint, keys.p256dh, keys.auth);
  res.json({ ok: true });
});

router.post('/api/push/unsubscribe', requireAuth, (req, res) => {
  const { endpoint } = req.body || {};
  if (endpoint) db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').run(endpoint, req.user.id);
  res.json({ ok: true });
});

// The App Store / Play Store build registers its platform token here.
router.post('/api/push/device', requireAuth, (req, res) => {
  const { token, platform } = req.body || {};
  if (typeof token !== 'string' || !/^[\w:.-]{20,4096}$/.test(token) || !['ios', 'android'].includes(platform)) {
    return res.status(400).json({ error: 'Invalid device' });
  }
  db.prepare(`
    INSERT INTO device_tokens (token, user_id, platform) VALUES (?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform, updated_at = datetime('now')
  `).run(token, req.user.id, platform);
  res.json({ ok: true });
});

router.delete('/api/push/device', requireAuth, (req, res) => {
  db.prepare('DELETE FROM device_tokens WHERE token = ? AND user_id = ?').run(String(req.body?.token || ''), req.user.id);
  res.json({ ok: true });
});

router.post('/api/push/test/:userId', requireAuth, requireAdmin, (req, res) => {
  const target = db.prepare('SELECT id, name FROM users WHERE id = ?').get(Number(req.params.userId));
  if (!target) return res.status(404).json({ error: 'User not found' });
  const devices = push.deviceCounts().get(target.id) || 0;
  if (!devices) return res.status(400).json({ error: `${target.name} has no device signed up for notifications yet` });
  notify([target.id], {
    title: 'Test notification',
    body: `Sent by ${req.user.name} — notifications are working on this device 🎉`,
    url: '/#/notifications',
  });
  res.json({ ok: true, devices });
});

router.post('/api/push/test', requireAuth, (req, res) => {
  push.pushToUser(req.user.id, {
    title: 'E&E Scheduling',
    body: 'Push notifications are working on this device 🎉',
    url: '/#/settings',
  }).catch(() => {});
  res.json({ ok: true });
});

module.exports = router;
