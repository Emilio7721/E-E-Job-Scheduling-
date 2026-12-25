const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');
const pg = require('pg');

/* Postgres (Supabase). The tables are in supabase/migrations.

   Each request gets one connection, opened on its first query and closed once
   its background work is done. On Cloudflare that connection goes through
   Hyperdrive, which keeps the real ones open, so opening it costs nothing. */

// Counts, sums and ids come back as ordinary numbers.
for (const type of [20, 1700]) pg.types.setTypeParser(type, Number);

let connectionString = () => process.env.DATABASE_URL;
const useDatabase = (fn) => { connectionString = fn; };

// Hands out turns, so nothing else lands in the middle of a transaction.
class Turns {
  constructor(query) { this.query = query; this.last = Promise.resolve(); }
  take(fn) {
    const turn = this.last.then(fn);
    this.last = turn.catch(() => {});
    return turn;
  }
}

const here = new AsyncLocalStorage(); // { turns, session }

function openSession() {
  let client = null;
  const query = async (text, values) => {
    if (!client) {
      client = new pg.Client({ connectionString: connectionString(), connectionTimeoutMillis: 10000 });
      client.on('error', () => {}); // a dropped connection shows up on the next query
      client.ready = client.connect();
    }
    await client.ready;
    return client.query(text, values);
  };
  return { turns: new Turns(query), tasks: [], events: [], close: async () => { await client?.end().catch(() => {}); } };
}

/* Runs `fn` with a connection of its own. Whatever it leaves for later (alerts
   to phones, live updates) happens in `finish`, which also closes up. */
function withSession(fn) {
  const session = openSession();
  const scope = { turns: session.turns, session };
  return {
    result: here.run(scope, fn),
    finish: () => here.run(scope, async () => {
      while (session.tasks.length) {
        await Promise.all(session.tasks.splice(0).map(async (task) => {
          try { await task(); } catch (err) { console.error('background work failed:', err); }
        }));
      }
      await session.close();
    }),
  };
}
const session = () => here.getStore()?.session;

// Does something after the answer has gone out.
const later = (task) => { session().tasks.push(task); };

const numbered = new Map(); // "?" to "$1" — query text is always a constant, so this stays small
function toPostgres(sql) {
  let text = numbered.get(sql);
  if (!text) { let n = 0; numbered.set(sql, text = sql.replace(/\?/g, () => `$${++n}`)); }
  return text;
}
const send = (text, args) => {
  const scope = here.getStore();
  // "abc" where an id belongs arrives as NaN: that matches nothing, which is right.
  return scope.turns.take(() => scope.turns.query(text, args.map((a) => (Number.isNaN(a) ? null : a))));
};

const db = {
  all: async (sql, ...args) => (await send(toPostgres(sql), args)).rows,
  get: async (sql, ...args) => (await send(toPostgres(sql), args)).rows[0],
  run: async (sql, ...args) => ({ changes: (await send(toPostgres(sql), args)).rowCount }),
  // An INSERT into a table with an id; returns the new one.
  insert: async (sql, ...args) => (await send(`${toPostgres(sql)} RETURNING id`, args)).rows[0].id,
  // Many rows in one round trip. Names come from the code, never from input.
  async insertMany(table, columns, rows, suffix = '') {
    for (let i = 0; i < rows.length; i += 500) {
      const part = rows.slice(i, i + 500);
      const marks = part.map((_, r) => `(${columns.map((__, c) => `$${r * columns.length + c + 1}`).join(', ')})`);
      await send(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${marks.join(', ')} ${suffix}`, part.flat());
    }
  },
};

// Runs `fn` as one all-or-nothing write.
function tx(fn) {
  const scope = here.getStore();
  if (scope.inTx) return fn(); // already inside one — join it
  const { turns: { query }, session: { tasks, events } } = scope;
  const queued = [tasks.length, events.length];
  return scope.turns.take(() => here.run({ ...scope, inTx: true, turns: new Turns(query) }, async () => {
    await query('BEGIN');
    try {
      const out = await fn();
      await query('COMMIT');
      return out;
    } catch (err) {
      await query('ROLLBACK');
      [tasks.length, events.length] = queued; // what didn't happen isn't announced
      throw err;
    }
  }));
}

/* A request that checks something and then acts on it, where two people doing
   it at the same moment must not both get through. Requests sharing a `name`
   take turns; the answer is sent once everything is saved, and a refusal
   (4xx) saves nothing. */
const oneAtATime = (name, handler) => async (req, res) => {
  const reply = res.send;
  let answer;
  res.send = (body) => { answer = [body]; return res; };
  const refused = new Error('refused');
  try {
    await tx(async () => {
      await db.get('SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(?))) AS l', name);
      await handler(req, res);
      if (res.statusCode >= 400) throw refused;
    });
  } catch (err) {
    if (err !== refused) { answer = null; throw err; }
  } finally { res.send = reply; }
  if (answer) res.send(answer[0]);
};

// Every user gets a unique 5-digit clock-in PIN.
async function newPin() {
  for (;;) {
    const pin = String(crypto.randomInt(10000, 100000));
    if (!await db.get('SELECT 1 FROM users WHERE pin = ?', pin)) return pin;
  }
}

module.exports = { db, tx, oneAtATime, newPin, withSession, session, later, useDatabase };
