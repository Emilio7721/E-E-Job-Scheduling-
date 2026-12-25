/* Runs the real app in this process against a Postgres of its own, with the
   clock parked where a test wants it. Each test file gets its own process. */
const { mock, after } = require('node:test');
const { startDatabase, startStorage, makeSecrets } = require('../scripts/local');

process.env.APP_TZ = 'America/Los_Angeles';

function setNow(iso) {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
}

async function start(now) {
  const [database, storage, secrets] = await Promise.all([startDatabase(), startStorage(), makeSecrets()]);
  Object.assign(process.env, secrets, { DATABASE_URL: database.url, SUPABASE_URL: storage.url, SUPABASE_SECRET_KEY: 'test' });
  if (now) setNow(now);
  const app = require('../server/app');
  const { db: queries, withSession } = require('../server/lib/db');
  const events = require('../server/lib/events');
  const { sweep } = require('../server/sweep');
  // What a request leaves for later is finished before a test goes on.
  const pending = new Set();
  const live = [];
  events.useDelivery(async (batch) => { live.push(...batch); });
  app.background = (work) => { pending.add(work); work.finally(() => pending.delete(work)); };
  const settled = async () => { while (pending.size) await Promise.all(pending); };
  const db = Object.fromEntries(Object.entries(queries).map(([name, fn]) => [name, async (...args) => {
    const { result, finish } = withSession(() => fn(...args));
    try { return await result; } finally { await finish(); }
  }]));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  after(async () => {
    server.closeAllConnections();
    server.close();
    await settled();
    storage.stop();
    await database.stop();
  });

  // person('GET', '/api/x', body) → { status, body, headers }
  function client(ip) {
    let cookie = '';
    const call = async (method, url, body, headers = {}) => {
      const res = await fetch(base + url, {
        method,
        headers: { 'Content-Type': 'application/json', cookie, ...(ip && { 'CF-Connecting-IP': ip }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const type = res.headers.get('content-type') || '';
      const out = type.includes('json') ? await res.json() : type.includes('pdf') ? Buffer.from(await res.arrayBuffer()) : await res.text();
      await settled();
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
  return { base, db, client, join, live, sweep };
}

module.exports = { start, setNow };
