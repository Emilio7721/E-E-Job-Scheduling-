const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { listRoles, listPositions } = require('../lib/queries');
const events = require('../lib/events');

/* ---------------------------------- roles ----------------------------------- */

router.get('/api/roles', requireAuth, async (req, res) => {
  res.json({ roles: await listRoles() });
});

router.post('/api/roles', requireAuth, requireAdmin, async (req, res) => {
  const { name } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Job name is required' });
  const newId = await db.insert('INSERT INTO roles (name) VALUES (?)', name.trim());
  events.broadcast('roles', {});
  res.json({ role: await db.get('SELECT * FROM roles WHERE id = ?', newId) });
});

router.patch('/api/roles/:id', requireAuth, requireAdmin, async (req, res) => {
  const { name } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Job name is required' });
  await db.run('UPDATE roles SET name = ? WHERE id = ?', name.trim(), Number(req.params.id));
  events.broadcast('roles', {});
  res.json({ ok: true });
});

router.delete('/api/roles/:id', requireAuth, requireAdmin, async (req, res) => {
  await db.run('UPDATE roles SET archived = 1 WHERE id = ?', Number(req.params.id));
  events.broadcast('roles', {});
  res.json({ ok: true });
});

/* -------------------------------- positions --------------------------------- */
/* Team positions are separate from clock-out jobs; a position can grant admin. */

router.get('/api/positions', requireAuth, async (req, res) => {
  res.json({ positions: await listPositions() });
});

router.post('/api/positions', requireAuth, requireAdmin, async (req, res) => {
  const { name, is_admin = false } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Position name is required' });
  const newId = await db.insert('INSERT INTO positions (name, is_admin) VALUES (?, ?)', name.trim(), is_admin ? 1 : 0);
  events.broadcast('positions', {});
  res.json({ position: await db.get('SELECT * FROM positions WHERE id = ?', newId) });
});

// Copies the job list into positions so every job can be someone's main
// position. Idempotent and case-insensitive — jobs already covered are skipped,
// and imported positions land at member level like any hand-added one.
router.post('/api/positions/import-jobs', requireAuth, requireAdmin, async (req, res) => {
  const jobs = await db.all('SELECT name FROM roles WHERE archived = 0 ORDER BY name');
  const taken = new Set(
    (await db.all('SELECT name FROM positions WHERE archived = 0')).map((p) => p.name.trim().toLowerCase())
  );
  const fresh = [];
  for (const job of jobs) {
    const name = job.name.trim();
    if (!name || taken.has(name.toLowerCase())) continue;
    taken.add(name.toLowerCase());
    fresh.push([name, 0]);
  }
  await db.insertMany('positions', ['name', 'is_admin'], fresh);
  const added = fresh.length;
  if (added) events.broadcast('positions', {});
  res.json({ added, positions: await listPositions() });
});

router.patch('/api/positions/:id', requireAuth, requireAdmin, async (req, res) => {
  const position = await db.get('SELECT * FROM positions WHERE id = ?', Number(req.params.id));
  if (!position) return res.status(404).json({ error: 'Position not found' });
  const { name = position.name, is_admin = position.is_admin } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Position name is required' });
  const adminFlag = is_admin ? 1 : 0;
  if (position.is_admin && !adminFlag) {
    // Removing admin permission demotes every holder — keep at least one admin.
    const remaining = (await db.get(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND (position_id IS NULL OR position_id != ?)`, position.id)).n;
    if (!remaining) return res.status(400).json({ error: 'This would leave no admins' });
  }
  await db.run('UPDATE positions SET name = ?, is_admin = ? WHERE id = ?', name.trim(), adminFlag, position.id);
  await db.run('UPDATE users SET role = ? WHERE position_id = ?', adminFlag ? 'admin' : 'member', position.id);
  events.broadcast('positions', {});
  res.json({ ok: true });
});

router.delete('/api/positions/:id', requireAuth, requireAdmin, async (req, res) => {
  await db.run('UPDATE positions SET archived = 1 WHERE id = ?', Number(req.params.id));
  await db.run('UPDATE users SET position_id = NULL WHERE position_id = ?', Number(req.params.id));
  events.broadcast('positions', {});
  res.json({ ok: true });
});

module.exports = router;
