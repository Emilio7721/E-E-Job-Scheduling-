/* Stand-ins for Supabase, for tests and for running the app on one computer:
   a real Postgres (PGlite) and a few lines that act like Storage. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const MIGRATIONS = path.join(__dirname, '..', 'supabase', 'migrations');

const migrations = () => fs.readdirSync(MIGRATIONS).sort().map((f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'));

/* PGlite is one Postgres session. This lets many clients share it by taking
   turns: a turn is everything up to a Sync, or a whole transaction. */
async function startDatabase(dir) {
  if (process.env.TEST_DATABASE_URL) return freshDatabase(process.env.TEST_DATABASE_URL);
  const { PGlite } = await import('@electric-sql/pglite');
  const pglite = await PGlite.create(dir);
  const { rows } = await pglite.query("SELECT to_regclass('public.users') AS made");
  if (!rows[0].made) for (const sql of migrations()) await pglite.exec(sql);

  let last = Promise.resolve();
  const server = net.createServer((socket) => {
    let waiting = Buffer.alloc(0);
    let greeted = false;
    let turn = []; // messages of the turn being collected
    let release = null; // held while this client is inside a transaction
    let work = Promise.resolve();
    const run = async (bytes) => {
      if (!release) {
        const before = last;
        last = new Promise((r) => { release = r; });
        await before;
      }
      const out = Buffer.from(await pglite.execProtocolRaw(bytes, { syncToFs: true }));
      if (!socket.destroyed) socket.write(out);
      if (out[out.length - 1] === 0x49) { release(); release = null; } // ReadyForQuery, "I"dle
    };
    const leave = () => { work = work.then(async () => { if (release) { await pglite.exec('ROLLBACK'); release(); release = null; } }).catch(() => {}); };
    socket.on('error', () => {}).on('close', leave).on('data', (chunk) => {
      waiting = Buffer.concat([waiting, chunk]);
      for (;;) {
        const head = greeted ? 1 : 0; // only the very first message has no type byte
        if (waiting.length < head + 4) return;
        const size = head + waiting.readInt32BE(head);
        if (waiting.length < size) return;
        const message = waiting.subarray(0, size);
        waiting = waiting.subarray(size);
        if (!greeted) {
          if (message.readInt32BE(4) === 80877103) { socket.write('N'); continue; } // no TLS here
          greeted = true;
          socket.write(Buffer.from('520000000800000000' + '5a0000000549', 'hex')); // welcome, ready
          continue;
        }
        const type = String.fromCharCode(message[0]);
        if (type === 'X') return socket.end();
        turn.push(message);
        if (type === 'S' || type === 'Q') { const bytes = Buffer.concat(turn); turn = []; work = work.then(() => run(bytes)).catch(() => socket.destroy()); }
      }
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return {
    url: `postgres://postgres:postgres@127.0.0.1:${server.address().port}/postgres?sslmode=disable`,
    stop: async () => { server.close(); await pglite.close(); },
  };
}

// The same on a full Postgres server, where requests truly overlap.
async function freshDatabase(base) {
  const { Client } = require('pg');
  const admin = new Client({ connectionString: base });
  await admin.connect();
  const name = `ee_test_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(base);
  url.pathname = `/${name}`;
  const client = new Client({ connectionString: String(url) });
  await client.connect();
  for (const sql of migrations()) await client.query(sql);
  await client.end();
  return { url: String(url), stop: async () => { await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}

function startStorage(dir, port = 0) {
  const files = new Map();
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const at = (name) => path.join(dir, crypto.createHash('sha256').update(name).digest('hex'));
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.replace('/storage/v1/object/documents/', ''));
    if (!req.headers.apikey) return res.writeHead(401).end();
    if (req.method === 'POST') {
      const parts = [];
      return req.on('data', (d) => parts.push(d)).on('end', () => {
        const bytes = Buffer.concat(parts);
        if (dir) fs.writeFileSync(at(name), bytes); else files.set(name, bytes);
        res.end('{}');
      });
    }
    const bytes = dir ? fs.existsSync(at(name)) && fs.readFileSync(at(name)) : files.get(name);
    if (!bytes) return res.writeHead(400).end('{"statusCode":"404","error":"not_found","message":"Object not found"}');
    res.end(bytes);
  });
  return new Promise((r) => { server.listen(port, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, stop: () => server.close() })); });
}

async function makeSecrets() {
  const webpush = require('web-push');
  const vapid = webpush.generateVAPIDKeys();
  return {
    SESSION_SECRET: crypto.randomBytes(48).toString('hex'),
    PAYROLL_AES_KEY: crypto.randomBytes(32).toString('hex'),
    VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
  };
}

module.exports = { startDatabase, freshDatabase, startStorage, makeSecrets };
