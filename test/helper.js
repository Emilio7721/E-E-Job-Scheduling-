/* Runs the real app in this process against a throwaway data folder, with the
   clock parked where a test wants it. Each test file gets its own process. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mock, after } = require('node:test');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ee-test-'));
Object.assign(process.env, { DATA_DIR, APP_TZ: 'America/Los_Angeles' });

function setNow(iso) {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
}

async function start(now) {
  if (now) setNow(now);
  const app = require('../server/app');
  const { db } = require('../server/lib/db');
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  });

  // person('GET', '/api/x', body) → { status, body, headers }
  function client(ip) {
    let cookie = '';
    const call = async (method, url, body, headers = {}) => {
      const res = await fetch(base + url, {
        method,
        headers: { 'Content-Type': 'application/json', cookie, ...(ip && { 'X-Forwarded-For': ip }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const type = res.headers.get('content-type') || '';
      const out = type.includes('json') ? await res.json() : type.includes('pdf') ? Buffer.from(await res.arrayBuffer()) : await res.text();
      return { status: res.status, body: out, headers: res.headers };
    };
    return call;
  }
  let phone = 2095550100;
  async function join(name) {
    const call = client();
    const { body } = await call('POST', '/api/auth/register', { name, phone: String(phone++) });
    return Object.assign(call, { pin: body.pin, id: body.user.id });
  }
  return { base, db, client, join };
}

module.exports = { start, setNow, DATA_DIR };
