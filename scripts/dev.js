/* `npm run dev`: the whole app on this computer, on Cloudflare's own runtime,
   with everything it saves in data/. No accounts needed. Set DATABASE_URL to
   use another Postgres. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { startDatabase, startStorage, makeSecrets } = require('./local');

const ROOT = path.join(__dirname, '..');
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const PORT = process.env.PORT || '3000';

(async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const db = process.env.DATABASE_URL ? { url: process.env.DATABASE_URL } : await startDatabase(path.join(DATA, 'postgres'));
  const storage = await startStorage(path.join(DATA, 'files'));
  const secretsFile = path.join(DATA, 'secrets.json');
  if (!fs.existsSync(secretsFile)) fs.writeFileSync(secretsFile, JSON.stringify(await makeSecrets(), null, 2), { mode: 0o600 });

  // Settings: made-up secrets, then a .dev.vars file if there is one.
  const vars = { ...JSON.parse(fs.readFileSync(secretsFile, 'utf8')), SUPABASE_URL: storage.url, SUPABASE_SECRET_KEY: 'local' };
  for (const name of ['APP_TZ', 'PUBLIC_URL']) if (process.env[name]) vars[name] = process.env[name];
  const own = path.join(ROOT, '.dev.vars');
  const envFile = path.join(DATA, 'dev.vars');
  fs.writeFileSync(envFile, Object.entries(vars).map(([k, v]) => `${k}=${JSON.stringify(v)}\n`).join('') + (fs.existsSync(own) ? fs.readFileSync(own, 'utf8') : ''), { mode: 0o600 });

  const child = spawn(process.execPath, [
    path.join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--port', PORT, '--ip', process.env.HOST || '127.0.0.1',
    '--env-file', envFile, '--persist-to', path.join(DATA, 'cloudflare'), '--show-interactive-dev-session=false', '--test-scheduled',
  ], {
    cwd: ROOT, stdio: 'inherit',
    env: { ...process.env, CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: db.url, WRANGLER_SEND_METRICS: 'false' },
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill('SIGTERM'));
  child.on('exit', async (code) => { storage.stop(); await db.stop?.(); process.exit(code ?? 0); });
})();
