const router = require('express').Router();
const { db } = require('../lib/db');
const { verifyToken, tokenFromReq } = require('../lib/auth');
const { settingsFor } = require('../lib/settings');
const push = require('../lib/push');
const q = require('../lib/queries');

// Everything the app needs to open, in one request. Someone who isn't signed
// in gets `{ user: null }` — an ordinary answer, not an error.
router.get('/api/bootstrap', async (req, res) => {
  const id = verifyToken(tokenFromReq(req));
  const user = id && await db.get('SELECT id, name, email, phone, role, position_id, color, pin FROM users WHERE id = ?', id);
  if (!user) return res.json({ user: null });
  res.json({
    user,
    vapidPublicKey: push.publicKey,
    nativePush: push.nativeReady,
    users: await q.listUsers(user),
    venues: await q.listVenues(),
    roles: await q.listRoles(),
    positions: await q.listPositions(),
    attire: await q.listAttire(),
    settings: await settingsFor(user),
    channels: await q.listChannels(user.id),
    notifications: await q.listNotifications(user.id),
  });
});

module.exports = router;
