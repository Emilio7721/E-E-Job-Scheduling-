const express = require('express');
const { db, withSession } = require('./lib/db');

/* The whole API and the public tip page. Everything else — the app's own page,
   scripts, icons — is served by Cloudflare straight from dist/. */

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true); // only Cloudflare can reach this, and worker/index.js sets the headers it reads

app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-cache');
  next();
});
app.use(express.json({ limit: '20mb' })); // uploaded documents and signature PNGs arrive as base64

// One database connection per request. `app.background` keeps the server alive
// until what the request left for later is done as well.
app.background = () => {};
app.use((req, res, next) => {
  const answered = new Promise((resolve) => { res.once('finish', resolve); res.once('close', resolve); });
  const { finish } = withSession(next);
  app.background(answered.then(finish));
});

app.get('/api/health', async (req, res) => {
  try {
    const { n } = await db.get('SELECT COUNT(*) AS n FROM users');
    res.json({ ok: true, users: n });
  } catch (err) {
    console.error('health check failed:', err);
    res.status(503).json({ ok: false, error: 'The database is not answering' });
  }
});

app.use(
  require('./routes/attire'), require('./routes/auth'), require('./routes/availability'), require('./routes/bootstrap'),
  require('./routes/catalog'), require('./routes/chat'), require('./routes/checklists'), require('./routes/forms'),
  require('./routes/hours'), require('./routes/kiosk'), require('./routes/knowledge'), require('./routes/notifications'),
  require('./routes/payroll'), require('./routes/posts'), require('./routes/settings'), require('./routes/shifts'),
  require('./routes/team'), require('./routes/texts'), require('./routes/time'), require('./routes/tips'), require('./routes/venues')
);

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // Postgres says what was wrong with a value: class 22 and 23 are bad input,
  // 23505 means someone (or a double tap) got there first.
  const status = err.code === '23505' ? 409 : /^2[23]\w{3}$/.test(err.code || '') ? 400 : err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status === 413 ? 'That file is too large'
      : status === 409 ? 'That was already done — refresh and check'
      : status < 500 ? 'That request could not be read' : 'Something went wrong',
  });
});

module.exports = app;
