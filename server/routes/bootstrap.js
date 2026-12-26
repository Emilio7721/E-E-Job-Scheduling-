const router = require('express').Router();
const { db } = require('../lib/db');
const { verifyToken, tokenFromReq } = require('../lib/auth');
const { settingsFor } = require('../lib/settings');
const push = require('../lib/push');
const q = require('../lib/queries');

// Everything the app needs to open, in one request. Someone who isn't signed
// in gets `{ user: null }` — an ordinary answer, not an error.
router.get('/api/bootstrap', (req, res) => {
  const id = verifyToken(tokenFromReq(req));
  const user = id && db.prepare('SELECT id, name, email, phone, role, position_id, color, pin FROM users WHERE id = ?').get(id);
  if (!user) return res.json({ user: null });
  res.json({
    user,
    vapidPublicKey: push.publicKey,
    nativePush: push.nativeReady,
    users: q.listUsers(user),
    venues: q.listVenues(),
    roles: q.listRoles(),
    positions: q.listPositions(),
    attire: q.listAttire(),
    settings: settingsFor(user),
    channels: q.listChannels(user.id),
    notifications: q.listNotifications(user.id),
  });
});

module.exports = router;
