const webpush = require('web-push');
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR } = require('./db');
const { nativeReady, sendNative } = require('./native-push');

// VAPID keys are generated once on first boot and persisted, so push
// subscriptions survive server restarts.
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');
let vapid;
if (fs.existsSync(VAPID_FILE)) {
  vapid = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
} else {
  vapid = webpush.generateVAPIDKeys();
  fs.writeFileSync(VAPID_FILE, JSON.stringify(vapid), { mode: 0o600 });
}

const contact = process.env.VAPID_CONTACT || 'mailto:admin@example.com';
webpush.setVapidDetails(contact, vapid.publicKey, vapid.privateKey);

const deleteSub = db.prepare('DELETE FROM push_subs WHERE endpoint = ?');
const deleteToken = db.prepare('DELETE FROM device_tokens WHERE token = ?');
const subsForUser = db.prepare('SELECT endpoint, p256dh, auth FROM push_subs WHERE user_id = ?');
const tokensForUser = db.prepare('SELECT token, platform FROM device_tokens WHERE user_id = ?');

/**
 * Send a push notification to every registered device of a user — browsers and
 * home-screen installs over web push, store installs over APNs / FCM.
 * Dead registrations (uninstalled app, revoked permission) are pruned.
 */
async function pushToUser(userId, payload) {
  const json = JSON.stringify(payload);
  const failed = (err) => console.error(`push to user ${userId} failed:`, err.statusCode || err.message);
  await Promise.all([
    ...subsForUser.all(userId).map((sub) => webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, json, { TTL: 60 * 60 * 24 }
    ).catch((err) => {
      if (err.statusCode === 404 || err.statusCode === 410) deleteSub.run(sub.endpoint);
      else failed(err);
    })),
    ...tokensForUser.all(userId).map(({ token, platform }) => sendNative(platform, token, payload)
      .then((r) => { if (r === 'gone') deleteToken.run(token); }).catch(failed)),
  ]);
}

// userId -> how many devices can receive a push.
function deviceCounts() {
  return new Map(db.prepare(`
    SELECT user_id, COUNT(*) AS n FROM (
      SELECT user_id FROM push_subs UNION ALL SELECT user_id FROM device_tokens
    ) GROUP BY user_id
  `).all().map((r) => [r.user_id, r.n]));
}

module.exports = { publicKey: vapid.publicKey, nativeReady, pushToUser, deviceCounts };
