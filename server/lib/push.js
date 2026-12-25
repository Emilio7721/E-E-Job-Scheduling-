const webpush = require('web-push');
const { db, later } = require('./db');
const { nativeReady, sendNative } = require('./native-push');

// These two never change: phones that said yes to alerts are tied to them.
const vapid = () => ({
  subject: process.env.VAPID_CONTACT || 'mailto:admin@example.com',
  publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY,
});

async function sendWeb(sub, json) {
  const { method, endpoint, headers, body } = await webpush.generateRequestDetails(
    { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, json, { TTL: 60 * 60 * 24, vapidDetails: vapid() }
  );
  delete headers['Content-Length'];
  const res = await fetch(endpoint, { method, headers, body, signal: AbortSignal.timeout(15000) });
  if (res.status === 404 || res.status === 410) return 'gone';
  if (!res.ok) throw new Error(`push service ${res.status} ${(await res.text()).slice(0, 200)}`);
  return 'ok';
}

/**
 * Send an alert to every registered device of these people — browsers and
 * home-screen installs over web push, store installs over APNs / FCM — once
 * the current request has been answered. Dead registrations (uninstalled app,
 * revoked permission) are pruned.
 */
function pushTo(userIds, payload) {
  if (!userIds.length) return;
  later(async () => {
    const json = JSON.stringify(payload);
    const subs = process.env.VAPID_PRIVATE_KEY
      ? await db.all('SELECT user_id, endpoint, p256dh, auth FROM push_subs WHERE user_id = ANY(?::bigint[])', userIds) : [];
    const tokens = nativeReady.ios || nativeReady.android
      ? await db.all('SELECT user_id, token, platform FROM device_tokens WHERE user_id = ANY(?::bigint[])', userIds) : [];
    const sends = [
      ...subs.map((s) => [s.user_id, () => sendWeb(s, json), () => db.run('DELETE FROM push_subs WHERE endpoint = ?', s.endpoint)]),
      ...tokens.map((t) => [t.user_id, () => sendNative(t.platform, t.token, payload), () => db.run('DELETE FROM device_tokens WHERE token = ?', t.token)]),
    ];
    await Promise.all(sends.map(async ([userId, go, forget]) => {
      try { if (await go() === 'gone') await forget(); } catch (err) { console.error(`push to user ${userId} failed:`, err.message); }
    }));
  });
}

// userId -> how many devices can receive a push.
async function deviceCounts() {
  return new Map((await db.all(`
    SELECT user_id, COUNT(*) AS n FROM (
      SELECT user_id FROM push_subs UNION ALL SELECT user_id FROM device_tokens
    ) AS d GROUP BY user_id
  `)).map((r) => [r.user_id, r.n]));
}

module.exports = { publicKey: process.env.VAPID_PUBLIC_KEY || null, nativeReady, pushTo, deviceCounts };
