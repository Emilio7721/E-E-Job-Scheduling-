const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const http2 = require('node:http2');
require('./helper');

/* Stand-ins for Apple and Google that check what a real one would. */
const listen = (s) => new Promise((r) => { s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)); });
const part = (jwt, i) => JSON.parse(Buffer.from(jwt.split('.')[i], 'base64url'));

test('alerts reach the iPhone and Android apps', async () => {
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = (k) => k.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const seen = {};

  const apple = http2.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; }).on('end', () => {
      const jwt = req.headers.authorization.slice(7);
      const [h, c, sig] = jwt.split('.');
      seen.appleSigned = crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
      seen.apple = { claims: part(jwt, 1), topic: req.headers['apns-topic'], body: JSON.parse(raw) };
      const gone = req.url.endsWith('/old');
      res.writeHead(gone ? 410 : 200);
      res.end(gone ? '{"reason":"Unregistered"}' : '');
    });
  });
  const google = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; }).on('end', () => {
      if (req.url === '/token') {
        const jwt = new URLSearchParams(raw).get('assertion');
        const [h, c, sig] = jwt.split('.');
        seen.googleSigned = crypto.verify('sha256', Buffer.from(`${h}.${c}`), rsa.publicKey, Buffer.from(sig, 'base64url'));
        return res.end('{"access_token":"abc"}');
      }
      seen.google = { url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) };
      res.statusCode = seen.google.body.message.token === 'old' ? 404 : 200;
      res.end('{}');
    });
  });
  const [appleHost, googleHost] = [await listen(apple), await listen(google)];
  Object.assign(process.env, {
    APNS_KEY: pem(ec).replace(/\n/g, '\\n'), APNS_KEY_ID: 'KEY', APNS_TEAM_ID: 'TEAM', APNS_BUNDLE_ID: 'com.example.app', APNS_HOST: appleHost,
    FCM_HOST: googleHost, FCM_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'a@b', private_key: pem(rsa), project_id: 'proj', token_uri: `${googleHost}/token` }),
  });
  const { sendNative, nativeReady } = require('../server/lib/native-push');
  assert.deepEqual(nativeReady, { ios: true, android: true });
  const msg = { title: 'Hi', body: 'There', url: '/#/pay', tag: 'x' };

  assert.equal(await sendNative('ios', 'tok', msg), 'ok');
  assert.ok(seen.appleSigned);
  assert.equal(seen.apple.claims.iss, 'TEAM');
  assert.equal(seen.apple.topic, 'com.example.app');
  assert.deepEqual(seen.apple.body.aps.alert, { title: 'Hi', body: 'There' });
  assert.equal(await sendNative('ios', 'old', msg), 'gone');

  assert.equal(await sendNative('android', 'tok', msg), 'ok');
  assert.ok(seen.googleSigned);
  assert.equal(seen.google.url, '/v1/projects/proj/messages:send');
  assert.equal(seen.google.auth, 'Bearer abc');
  assert.equal(seen.google.body.message.data.url, '/#/pay');
  assert.equal(await sendNative('android', 'old', msg), 'gone');
  apple.close();
  google.close();
  setImmediate(() => process.exit()); // the client keeps its HTTP/2 connection for reuse
});
