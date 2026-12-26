/* Copies everything from the old server (its SQLite file and documents folder)
   into Supabase, once, and proves nothing was lost. The old data is only read.

     DATABASE_URL=… SUPABASE_URL=… SUPABASE_SECRET_KEY=… node scripts/import.js /data [secrets.json]

   PINs, sign-ins, alert subscriptions and encrypted bank details carry over:
   the keys behind them are written to the secrets file, for
   `wrangler secret bulk`. Get rid of that file afterwards. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Client } = require('pg');
const { saveFile, readFile, PNG_MAGIC } = require('../server/lib/uploads');

const [from = '/data', secretsFile = 'cloudflare-secrets.json'] = process.argv.slice(2);
const stop = (why) => { throw Object.assign(new Error(why), { plain: true }); };
const read = (name) => { try { return fs.readFileSync(path.join(from, name), 'utf8').trim(); } catch { return ''; } };

function collectSecrets() {
  // The old app turned its payroll key into the real one this way.
  const derive = (secret) => crypto.scryptSync(secret, 'ee-payroll-v1', 32).toString('hex');
  const [key = crypto.randomBytes(32).toString('hex'), old] = [process.env.PAYROLL_KEY?.trim(), read('payroll.key')].filter(Boolean).map(derive);
  const session = read('secret.key');
  const vapid = JSON.parse(read('vapid.json') || 'null');
  if (!session || !vapid) stop(`secret.key or vapid.json is missing from ${from} — is that the right folder?`);
  return {
    SESSION_SECRET: session, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
    PAYROLL_AES_KEY: key, ...(old && { PAYROLL_AES_KEY_OLD: old }),
    SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
  };
}

const typeOf = (bytes) => (bytes.subarray(0, 4).toString() === '%PDF' ? 'application/pdf'
  : bytes.subarray(0, 8).toString('hex') === PNG_MAGIC ? 'image/png' : 'image/jpeg');

async function copyFiles() {
  const dir = path.join(from, 'documents');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isFile()) : [];
  for (const name of names) {
    const bytes = fs.readFileSync(path.join(dir, name));
    await saveFile(name, bytes, typeOf(bytes));
    if (!(await readFile(name))?.equals(bytes)) stop(`${name} did not arrive intact`);
  }
  return new Set(names);
}

async function main() {
  for (const name of ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY']) if (!process.env[name]) stop(`Set ${name} first`);
  if (!fs.existsSync(path.join(from, 'app.db'))) stop(`There is no app.db in ${from}`);
  const secrets = collectSecrets();
  const old = new DatabaseSync(path.join(from, 'app.db'), { readOnly: true });
  old.exec('BEGIN'); // one moment in time, even if someone is still using it

  const pg = new Client({ connectionString: process.env.DATABASE_URL });
  await pg.connect();
  try {
    if (Number((await pg.query('SELECT COUNT(*) AS n FROM users')).rows[0].n)) stop('The new database already has people in it. Start from an empty one.');
    const { rows: columns } = await pg.query(`
      SELECT table_name, column_name, data_type, is_identity FROM information_schema.columns WHERE table_schema = 'public' ORDER BY ordinal_position`);
    const { rows: links } = await pg.query(`
      SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace`);
    const tables = new Map();
    for (const c of columns) tables.set(c.table_name, [...(tables.get(c.table_name) || []), c]);
    const order = []; // whoever is pointed at goes first
    const visit = (t) => {
      if (order.includes(t)) return;
      for (const l of links) if (l.child === t && l.parent !== t) visit(l.parent);
      order.push(t);
    };
    [...tables.keys()].sort().forEach(visit);

    const known = old.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map((t) => t.name);
    const strays = known.filter((t) => !tables.has(t));
    if (strays.length) stop(`The old database has tables this version does not know: ${strays.join(', ')}`);

    const files = await copyFiles();
    console.log(`${files.size} files copied and checked`);

    // Documents used to be stored as a path on the server's disk; now by name.
    let missing = 0;
    const fileName = (p) => {
      if (!p) return null;
      const name = path.basename(p);
      if (!files.has(name)) missing++;
      return name;
    };
    const fix = (table, column, value, type) => {
      if (['photo_path', 'doc_path', 'signed_path'].includes(column)) return fileName(value);
      if (table === 'checklist_submissions' && column === 'photos') {
        return JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(value || '{}')).map(([k, p]) => [k, fileName(p)])));
      }
      return type !== 'text' && value === '' ? null : value; // SQLite let a blank into a number column
    };
    // The same for the same values, whatever order the rows come in.
    const digest = (rows) => crypto.createHash('sha256').update(rows.map((r) => JSON.stringify(r)).sort().join('\n')).digest('hex');

    await pg.query('BEGIN');
    await pg.query('DELETE FROM channels'); // the General channel every new database starts with
    let total = 0;
    for (const table of order.filter((t) => known.includes(t))) {
      const has = old.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
      const extra = has.filter((c) => !tables.get(table).some((n) => n.column_name === c));
      if (extra.length) stop(`${table} has columns this version does not know: ${extra.join(', ')}`);
      const cols = tables.get(table).filter((c) => has.includes(c.column_name));
      const names = cols.map((c) => `"${c.column_name}"`).join(', ');
      const rows = old.prepare(`SELECT ${names} FROM "${table}"`).all()
        .map((r) => cols.map((c) => fix(table, c.column_name, r[c.column_name], c.data_type)));
      for (let i = 0; i < rows.length; i += 500) {
        const part = rows.slice(i, i + 500);
        const marks = part.map((_, r) => `(${cols.map((__, c) => `$${r * cols.length + c + 1}`).join(', ')})`);
        await pg.query(`INSERT INTO "${table}" (${names}) VALUES ${marks.join(', ')}`, part.flat());
      }

      // Read back and compare every value, not just how many rows there are.
      const back = (await pg.query(`SELECT ${names} FROM "${table}"`)).rows
        .map((r) => cols.map((c) => { const v = r[c.column_name]; return v === null || c.data_type === 'text' ? v : Number(v); }));
      if (back.length !== rows.length || digest(back) !== digest(rows)) stop(`${table} did not come across exactly`);

      const id = cols.findIndex((c) => c.is_identity === 'YES');
      if (id >= 0) {
        // New rows carry on after the highest number ever used, removed ones included.
        const used = old.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table)?.seq || 0;
        const highest = rows.reduce((n, r) => Math.max(n, r[id]), used);
        if (highest) await pg.query(`SELECT setval(pg_get_serial_sequence($1, 'id'), $2)`, [table, highest]);
      }
      total += rows.length;
      if (rows.length) console.log(`${String(rows.length).padStart(7)}  ${table}`);
    }
    fs.writeFileSync(secretsFile, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
    await pg.query('COMMIT');
    console.log(`\nDone: ${total} rows, every value compared. Keys are in ${secretsFile}.`);
    if (missing) console.log(`${missing} records point at files that were already missing on the old server.`);
  } finally {
    await pg.end(); // anything unfinished is undone
  }
}

main().catch((err) => { console.error(err.plain ? err.message : err); process.exitCode = 1; });
