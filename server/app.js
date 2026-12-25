const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const compression = require('compression');
const { db, DATA_DIR } = require('./lib/db');
const { verifyToken, tokenFromReq } = require('./lib/auth');
const events = require('./lib/events');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const app = express();
app.disable('x-powered-by');
// How many proxies sit in front (Railway, Caddy, nginx): lets req.ip and
// req.secure describe the real visitor instead of the proxy.
app.set('trust proxy', process.env.TRUST_PROXY === undefined ? 1 : Number(process.env.TRUST_PROXY) || false);

app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-cache');
  next();
});

/* ---------------------------------- static --------------------------------- */
/* Served before anything else. The build names every script and stylesheet by
   its content and compresses it once, so phones keep them forever and the
   server never compresses the same file twice. */

const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
app.get('/assets/:file', (req, res) => {
  const { file } = req.params;
  const type = TYPES[path.extname(file)];
  if (!type || !/^[\w.-]+$/.test(file)) return res.status(404).end();
  const encoding = req.acceptsEncodings('br', 'gzip');
  const suffix = { br: '.br', gzip: '.gz' }[encoding] || '';
  res.set({ 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', Vary: 'Accept-Encoding' });
  if (suffix) res.set('Content-Encoding', encoding);
  res.sendFile(file + suffix, { root: path.join(DIST, 'assets'), cacheControl: false }, (err) => {
    if (err && !res.headersSent) { res.removeHeader('Content-Encoding'); res.set('Cache-Control', 'no-store').status(404).end(); }
  });
});

app.use(compression({
  filter: (req, res) => !/event-stream/.test(res.getHeader('Content-Type') || '') && compression.filter(req, res),
}));
app.use(express.static(DIST, { index: false, maxAge: 0 }));
app.use(express.static(path.join(ROOT, 'public'), { index: false, maxAge: '1d' }));

/* ----------------------------------- api ----------------------------------- */

app.use(express.json({ limit: '20mb' })); // uploaded documents and signature PNGs arrive as base64

// What a platform health check should hit. The catch-all below serves the app
// shell for any unknown path, so "/" answers 200 even when the database is
// unreachable — this actually touches it, and reports the data directory so a
// misconfigured volume mount shows up immediately instead of silently starting
// a brand-new database on ephemeral disk.
app.get('/api/health', (req, res) => {
  try {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
    res.json({ ok: true, users: n, data_dir: DATA_DIR, uptime: Math.round(process.uptime()) });
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message });
  }
});

app.get('/api/events', (req, res) => {
  const userId = verifyToken(tokenFromReq(req));
  if (!userId) return res.status(401).end();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
  });
  res.write('event: hello\ndata: {}\n\n');
  events.addClient(userId, res);
});

for (const file of fs.readdirSync(path.join(__dirname, 'routes'))) {
  if (file.endsWith('.js')) app.use(require(`./routes/${file}`));
}

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.get(/.*/, (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(DIST, 'index.html'));
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status === 413 ? 'That file is too large' : status < 500 ? 'That request could not be read' : 'Something went wrong' });
});

module.exports = app;
