/* Puts the app online: makes the Supabase project, its tables and its file
   storage, connects Cloudflare to it, and deploys. Safe to run again after a
   failure — it carries on where it stopped.

     node scripts/setup.js

   Cloudflare signs in through the browser. Supabase asks for an access token
   (supabase.com/dashboard/account/tokens), which is used here and not saved.
   For no questions: SUPABASE_ACCESS_TOKEN and CLOUDFLARE_API_TOKEN. Also
   APP_TZ, SUPABASE_REGION and SUPABASE_ORG, when the defaults do not suit. */
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { makeSecrets } = require('./local');

const ROOT = path.join(__dirname, '..');
const NAME = 'ee-job-scheduling';
const REGION = process.env.SUPABASE_REGION || 'us-west-1';
const APP_TZ = process.env.APP_TZ || 'America/Los_Angeles';
const SECRETS = path.join(ROOT, 'cloudflare-secrets.json'); // what the app is given
const STATE = path.join(ROOT, 'setup-state.json'); // the database password, until setup is done
const CONFIG = path.join(ROOT, 'wrangler.jsonc');
const NO_DATABASE_YET = '0'.repeat(32);

const stop = (why) => { throw Object.assign(new Error(why), { plain: true }); };
const load = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const save = (file, data) => fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function askHidden(question) {
  if (!process.stdin.isTTY) stop('Set SUPABASE_ACCESS_TOKEN first');
  return new Promise((resolve) => {
    process.stdout.write(question);
    let typed = '';
    process.stdin.setRawMode(true).setEncoding('utf8').resume().on('data', function onKey(text) {
      for (const c of text) {
        if (c === '\u0003') process.exit(130);
        if (c === '\r' || c === '\n') {
          process.stdin.off('data', onKey).setRawMode(false).pause();
          process.stdout.write('\n');
          resolve(typed.trim());
          return;
        }
        typed = c === '\u007f' || c === '\b' ? typed.slice(0, -1) : typed + c;
      }
    });
  });
}

let token;
async function supabase(method, url, body) {
  const res = await fetch(`https://api.supabase.com/v1${url}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status === 401) stop('Supabase did not accept that access token.');
  if (!res.ok) stop(`Supabase said no to ${method} ${url} (${res.status}): ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function wrangler(args, { show = true, allowFail = false } = {}) {
  const run = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), ...args], {
    cwd: ROOT, encoding: 'utf8', stdio: ['inherit', show ? 'inherit' : 'pipe', show ? 'inherit' : 'pipe'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  if (run.status !== 0 && !allowFail) stop(`Cloudflare step "${args[0]}" failed. ${run.stderr || ''}`);
  return { ok: run.status === 0, out: `${run.stdout || ''}${run.stderr || ''}` };
}

async function makeProject() {
  let state = load(STATE);
  const there = (await supabase('GET', '/projects')).find((p) => p.name === NAME);
  if (there && !state) stop(`Supabase already has a project called ${NAME}, and its database password is not on this computer. Remove or rename that project, or finish by hand with docs/DEPLOY.md.`);
  if (!state) save(STATE, state = { password: crypto.randomBytes(24).toString('hex') });
  if (there) return { ref: there.ref || there.id, state };
  const orgs = await supabase('GET', '/organizations');
  const org = process.env.SUPABASE_ORG ? orgs.find((o) => [o.slug, o.name].includes(process.env.SUPABASE_ORG)) : orgs[0];
  if (!org) stop('No Supabase organization found on that account.');
  if (orgs.length > 1 && !process.env.SUPABASE_ORG) stop(`That account has several organizations. Set SUPABASE_ORG to one of: ${orgs.map((o) => o.name).join(', ')}`);
  console.log(`Making the Supabase project in ${REGION}…`);
  const made = await supabase('POST', '/projects', {
    name: NAME, organization_slug: org.slug, db_pass: state.password, region_selection: { type: 'specific', code: REGION },
  });
  return { ref: made.ref || made.id, state };
}

async function waitUntilUp(ref) {
  for (let i = 0; i < 60; i++) {
    const { status } = await supabase('GET', `/projects/${ref}`);
    if (status === 'ACTIVE_HEALTHY') {
      const parts = await supabase('GET', `/projects/${ref}/health?services=db&services=storage`);
      if (parts.every((p) => p.status === 'ACTIVE_HEALTHY')) return;
    }
    if (i % 4 === 0) console.log('Waiting for the database to start…');
    await sleep(5000);
  }
  stop('The database is still starting. Run this again in a few minutes.');
}

async function makeTables(ref) {
  const query = (sql) => supabase('POST', `/projects/${ref}/database/query`, { query: sql });
  const [{ there }] = await query(`SELECT to_regclass('public.users') IS NOT NULL AS there`);
  if (there) return;
  const dir = path.join(ROOT, 'supabase/migrations');
  const sql = fs.readdirSync(dir).sort().map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  await query(`BEGIN;\n${sql}\nCOMMIT;`);
  console.log('Tables and file storage made.');
}

async function secretKey(ref) {
  const keys = await supabase('GET', `/projects/${ref}/api-keys?reveal=true`);
  const key = keys.find((k) => k.type === 'secret' && k.api_key)
    || await supabase('POST', `/projects/${ref}/api-keys?reveal=true`, { type: 'secret', name: 'ee_app' });
  return key.api_key;
}

async function connectCloudflare(ref, password) {
  const config = fs.readFileSync(CONFIG, 'utf8');
  if (!config.includes(NO_DATABASE_YET)) return;
  const pooler = (await supabase('GET', `/projects/${ref}/config/database/pooler`)).find((p) => p.database_type === 'PRIMARY');
  const addresses = [`postgres://postgres:${password}@db.${ref}.supabase.co:5432/postgres`];
  // The session pooler answers on 5432 whichever mode the project lists.
  if (pooler) addresses.push(`postgres://postgres.${ref}:${password}@${pooler.db_host}:5432/postgres`);
  let out = '';
  for (const address of addresses) {
    const made = wrangler(['hyperdrive', 'create', NAME, '--caching-disabled', `--connection-string=${address}`], { show: false, allowFail: true });
    const id = made.ok && made.out.match(/\b[0-9a-f]{32}\b/)?.[0];
    if (id) {
      fs.writeFileSync(CONFIG, config.replace(NO_DATABASE_YET, id));
      console.log('Cloudflare is connected to the database.');
      return;
    }
    out = made.out.replaceAll(password, '(password)');
  }
  stop(`Cloudflare could not connect to the database:\n${out}`);
}

async function main() {
  if (!process.env.CLOUDFLARE_API_TOKEN && !wrangler(['whoami'], { show: false, allowFail: true }).out.includes('You are logged in')) wrangler(['login']);
  token = process.env.SUPABASE_ACCESS_TOKEN || await askHidden('Supabase access token (it stays hidden): ');

  const { ref, state } = await makeProject();
  await waitUntilUp(ref);
  await makeTables(ref);
  const secrets = {
    ...(load(SECRETS) || await makeSecrets()), APP_TZ, SUPABASE_URL: `https://${ref}.supabase.co`, SUPABASE_SECRET_KEY: await secretKey(ref),
  };
  save(SECRETS, secrets);
  await connectCloudflare(ref, state.password);
  wrangler(['deploy', '--secrets-file', SECRETS]);
  console.log(`
The app is online, at the workers.dev address above. Sign up first: the first
account becomes the admin.

Keep the contents of cloudflare-secrets.json and setup-state.json in a password
manager, then get rid of both files.`);
}

main().catch((err) => { console.error(err.plain ? err.message : err); process.exitCode = 1; });
