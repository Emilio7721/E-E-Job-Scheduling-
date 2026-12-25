const crypto = require('node:crypto');
const http2 = require('node:http2');

/* Alerts for the App Store and Play Store builds. Web push does not exist
   inside a native app, so those phones are reached the platform's own way:
   Apple's APNs for iPhones, Google's FCM for Android. Each side switches on
   when its credentials are in the environment — see docs/MOBILE.md. */

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
function jwt(header, claims, key, opts = {}) {
  const body = `${b64(header)}.${b64(claims)}`;
  return `${body}.${crypto.sign('sha256', Buffer.from(body), { key, ...opts }).toString('base64url')}`;
}
// Hosting dashboards often store a pasted key with literal "\n" in it.
const pem = (v) => String(v || '').replace(/\\n/g, '\n').trim();

/* ----------------------------------- apple ---------------------------------- */

const apns = {
  key: pem(process.env.APNS_KEY),
  keyId: process.env.APNS_KEY_ID,
  teamId: process.env.APNS_TEAM_ID,
  topic: process.env.APNS_BUNDLE_ID,
  host: process.env.APNS_HOST || 'https://api.push.apple.com',
};
const iosReady = !!(apns.key && apns.keyId && apns.teamId && apns.topic);

let apnsToken = { value: '', ts: 0 };
function apnsAuth() { // Apple wants a token reused for 20–60 minutes, not minted per message
  if (Date.now() - apnsToken.ts > 40 * 60 * 1000) {
    const iat = Math.floor(Date.now() / 1000);
    apnsToken = {
      value: jwt({ alg: 'ES256', kid: apns.keyId }, { iss: apns.teamId, iat }, apns.key, { dsaEncoding: 'ieee-p1363' }),
      ts: Date.now(),
    };
  }
  return apnsToken.value;
}

let session = null; // one HTTP/2 connection carries every message
function apnsSession() {
  if (session && !session.closed && !session.destroyed) return session;
  session = http2.connect(apns.host);
  session.on('error', () => session?.destroy());
  session.on('goaway', () => session?.close());
  session.setTimeout(5 * 60 * 1000, () => session?.close());
  session.unref();
  return session;
}

// Resolves to 'ok', or 'gone' when the app was removed from that phone.
function sendApple(token, { title, body, url, tag }) {
  return new Promise((resolve, reject) => {
    const req = apnsSession().request({
      ':method': 'POST', ':path': `/3/device/${token}`,
      authorization: `bearer ${apnsAuth()}`,
      'apns-topic': apns.topic, 'apns-push-type': 'alert', 'apns-priority': '10',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + 86400),
    });
    let status = 0;
    let text = '';
    req.setTimeout(15000, () => req.close());
    req.on('response', (h) => { status = h[':status']; });
    req.on('data', (d) => { text += d; });
    req.on('error', reject);
    req.on('close', () => {
      if (status === 200) resolve('ok');
      else if (status === 410 || /BadDeviceToken|Unregistered/.test(text)) resolve('gone');
      else reject(new Error(`APNs ${status || 'timeout'} ${text}`));
    });
    req.end(JSON.stringify({ aps: { alert: { title, body }, sound: 'default', 'thread-id': tag }, url }));
  });
}

/* ---------------------------------- android --------------------------------- */

let google = null;
if (process.env.FCM_SERVICE_ACCOUNT) {
  try { google = JSON.parse(process.env.FCM_SERVICE_ACCOUNT); }
  catch { console.error('FCM_SERVICE_ACCOUNT is not valid JSON — Android app notifications are off'); }
}
const androidReady = !!(google?.client_email && google?.private_key && google?.project_id);
const FCM_HOST = process.env.FCM_HOST || 'https://fcm.googleapis.com';

let googleToken = { value: null, until: 0 };
function googleAuth() {
  if (Date.now() < googleToken.until) return googleToken.value;
  const iat = Math.floor(Date.now() / 1000);
  const tokenUri = google.token_uri || 'https://oauth2.googleapis.com/token';
  const assertion = jwt({ alg: 'RS256', typ: 'JWT' }, {
    iss: google.client_email, aud: tokenUri, iat, exp: iat + 3600,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
  }, pem(google.private_key));
  const value = fetch(tokenUri, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(15000),
  }).then(async (r) => {
    if (!r.ok) throw new Error(`Google sign-in ${r.status}`);
    return (await r.json()).access_token;
  });
  googleToken = { value, until: Date.now() + 50 * 60 * 1000 };
  value.catch(() => { googleToken.until = 0; });
  return value;
}

async function sendAndroid(token, { title, body, url, tag }) {
  const res = await fetch(`${FCM_HOST}/v1/projects/${google.project_id}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await googleAuth()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        token, data: { url: url || '/' }, notification: { title, body },
        android: { priority: 'HIGH', ttl: '86400s', notification: { sound: 'default', ...(tag && { tag }) } },
      },
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.ok) return 'ok';
  const text = await res.text();
  if (res.status === 404 || /UNREGISTERED/.test(text)) return 'gone';
  throw new Error(`FCM ${res.status} ${text.slice(0, 200)}`);
}

module.exports = {
  nativeReady: { ios: iosReady, android: androidReady },
  sendNative(platform, token, payload) {
    if (platform === 'ios') return iosReady ? sendApple(token, payload) : Promise.resolve('off');
    return androidReady ? sendAndroid(token, payload) : Promise.resolve('off');
  },
};
