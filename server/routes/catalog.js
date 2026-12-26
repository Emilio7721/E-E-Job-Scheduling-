const router = require('express').Router();
const { db, tx } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { listRoles, listPositions } = require('../lib/queries');
const events = require('../lib/events');

/* ---------------------------------- roles ----------------------------------- */

router.get('/api/roles', requireAuth, (req, res) => {
  res.json({ roles: listRoles() });
});

router.post('/api/roles', requireAuth, requireAdmin, (req, res) => {
  const { name } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Job name is required' });
  const info = db.prepare('INSERT INTO roles (name) VALUES (?)').run(name.trim());
  events.broadcast('roles', {});
  res.json({ role: db.prepare('SELECT * FROM roles WHERE id = ?').get(Number(info.lastInsertRowid)) });
});

router.patch('/api/roles/:id', requireAuth, requireAdmin, (req, res) => {
  const { name } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Job name is required' });
  db.prepare('UPDATE roles SET name = ? WHERE id = ?').run(name.trim(), Number(req.params.id));
  events.broadcast('roles', {});
  res.json({ ok: true });
});

router.delete('/api/roles/:id', requireAuth, requireAdmin, (req, res) => {
  db.prepare('UPDATE roles SET archived = 1 WHERE id = ?').run(Number(req.params.id));
  events.broadcast('roles', {});
  res.json({ ok: true });
});

/* -------------------------------- positions --------------------------------- */
/* Team positions are separate from clock-out jobs; a position can grant admin. */

router.get('/api/positions', requireAuth, (req, res) => {
  res.json({ positions: listPositions() });
});

router.post('/api/positions', requireAuth, requireAdmin, (req, res) => {
  const { name, is_admin = false } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Position name is required' });
  const info = db.prepare('INSERT INTO positions (name, is_admin) VALUES (?, ?)').run(name.trim(), is_admin ? 1 : 0);
  events.broadcast('positions', {});
  res.json({ position: db.prepare('SELECT * FROM positions WHERE id = ?').get(Number(info.lastInsertRowid)) });
});

// Copies the job list into positions so every job can be someone's main
// position. Idempotent and case-insensitive — jobs already covered are skipped,
// and imported positions land at member level like any hand-added one.
router.post('/api/positions/import-jobs', requireAuth, requireAdmin, (req, res) => {
  const jobs = db.prepare('SELECT name FROM roles WHERE archived = 0 ORDER BY name').all();
  const taken = new Set(
    db.prepare('SELECT name FROM positions WHERE archived = 0').all().map((p) => p.name.trim().toLowerCase())
  );
  const insert = db.prepare('INSERT INTO positions (name, is_admin) VALUES (?, 0)');
  let added = 0;
  tx(() => { for (const job of jobs) {
    const name = job.name.trim();
    if (!name || taken.has(name.toLowerCase())) continue;
    taken.add(name.toLowerCase());
    insert.run(name);
    added += 1;
  } });
  if (added) events.broadcast('positions', {});
  res.json({ added, positions: listPositions() });
});

router.patch('/api/positions/:id', requireAuth, requireAdmin, (req, res) => {
  const position = db.prepare('SELECT * FROM positions WHERE id = ?').get(Number(req.params.id));
  if (!position) return res.status(404).json({ error: 'Position not found' });
  const { name = position.name, is_admin = position.is_admin } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Position name is required' });
  const adminFlag = is_admin ? 1 : 0;
  if (position.is_admin && !adminFlag) {
    // Removing admin permission demotes every holder — keep at least one admin.
    const remaining = db.prepare(
      `SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND (position_id IS NULL OR position_id != ?)`
    ).get(position.id).n;
    if (!remaining) return res.status(400).json({ error: 'This would leave no admins' });
  }
  db.prepare('UPDATE positions SET name = ?, is_admin = ? WHERE id = ?').run(name.trim(), adminFlag, position.id);
  db.prepare('UPDATE users SET role = ? WHERE position_id = ?').run(adminFlag ? 'admin' : 'member', position.id);
  events.broadcast('positions', {});
  res.json({ ok: true });
});

router.delete('/api/positions/:id', requireAuth, requireAdmin, (req, res) => {
  db.prepare('UPDATE positions SET archived = 1 WHERE id = ?').run(Number(req.params.id));
  db.prepare('UPDATE users SET position_id = NULL WHERE position_id = ?').run(Number(req.params.id));
  events.broadcast('positions', {});
  res.json({ ok: true });
});

module.exports = router;
