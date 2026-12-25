const router = require('express').Router();
const { db, tx, newPin } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { nameKey } = require('../lib/names');
const { listUsers } = require('../lib/queries');
const events = require('../lib/events');

// Bulk import of a payroll roster: assigns Worker IDs to matching team members
// and remembers the rest for whoever signs up later.
router.post('/api/users/worker-ids/import', requireAuth, requireAdmin, (req, res) => {
  const rows = Array.isArray(req.body?.entries) ? req.body.entries : null;
  if (!rows) return res.status(400).json({ error: 'Nothing to import' });
  if (rows.length > 2000) return res.status(400).json({ error: 'That list is too long' });

  const users = db.prepare('SELECT id, name, worker_id FROM users').all();
  const byKey = new Map();
  for (const u of users) {
    const key = nameKey(u.name);
    if (!key) continue;
    if (byKey.has(key)) byKey.get(key).push(u); else byKey.set(key, [u]);
  }

  const remember = db.prepare(`
    INSERT INTO worker_id_roster (name_key, display_name, worker_id) VALUES (?, ?, ?)
    ON CONFLICT(name_key) DO UPDATE SET display_name = excluded.display_name, worker_id = excluded.worker_id
  `);
  const assign = db.prepare('UPDATE users SET worker_id = ? WHERE id = ?');

  const assigned = [];
  const pending = [];
  const ambiguous = [];
  const skipped = [];
  const seenIds = new Set(users.filter((u) => u.worker_id).map((u) => u.worker_id));

  tx(() => { for (const row of rows) {
    const name = String(row?.name || '').trim();
    const workerId = String(row?.worker_id || '').trim();
    if (!name || !/^[a-z0-9]{1,10}$/i.test(workerId)) {
      skipped.push({ name, worker_id: workerId, reason: 'invalid' });
      continue;
    }
    const key = nameKey(name);
    if (!key) { skipped.push({ name, worker_id: workerId, reason: 'invalid' }); continue; }
    remember.run(key, name, workerId);

    const matches = byKey.get(key) || [];
    if (matches.length > 1) { ambiguous.push({ name, worker_id: workerId }); continue; }
    if (!matches.length) { pending.push({ name, worker_id: workerId }); continue; }

    const user = matches[0];
    if (user.worker_id === workerId) { assigned.push({ name: user.name, worker_id: workerId }); continue; }
    if (seenIds.has(workerId) && user.worker_id !== workerId) {
      skipped.push({ name, worker_id: workerId, reason: 'already used by someone else' });
      continue;
    }
    assign.run(workerId, user.id);
    seenIds.add(workerId);
    assigned.push({ name: user.name, worker_id: workerId });
  } });

  events.broadcast('users', {});
  res.json({
    assigned, pending, ambiguous, skipped,
    counts: {
      assigned: assigned.length, pending: pending.length,
      ambiguous: ambiguous.length, skipped: skipped.length,
    },
  });
});

/* ---------------------------------- team ---------------------------------- */

router.get('/api/users', requireAuth, (req, res) => {
  res.json({ users: listUsers(req.user) });
});

router.patch('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!target) return res.status(404).json({ error: 'User not found' });
  const { role = target.role, position_id, worker_id } = req.body || {};
  if (worker_id !== undefined) {
    const wid = String(worker_id || '').trim();
    if (wid && !/^[a-z0-9]{1,10}$/i.test(wid)) {
      return res.status(400).json({ error: 'Worker ID must be up to 10 letters or numbers' });
    }
    const clash = wid ? db.prepare('SELECT id FROM users WHERE worker_id = ? AND id != ?').get(wid, target.id) : null;
    if (clash) return res.status(409).json({ error: 'Another team member already has that Worker ID' });
    db.prepare('UPDATE users SET worker_id = ? WHERE id = ?').run(wid || null, target.id);
  }
  if (!['admin', 'member'].includes(role)) return res.status(400).json({ error: 'Invalid role' });

  // A position with admin permission makes the person an admin.
  const newPositionId = position_id === undefined ? target.position_id : (Number(position_id) || null);
  let newRole = role;
  if (newPositionId) {
    const position = db.prepare('SELECT * FROM positions WHERE id = ?').get(newPositionId);
    if (!position) return res.status(400).json({ error: 'Unknown position' });
    newRole = position.is_admin ? 'admin' : 'member';
  }
  if (newRole !== target.role && target.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot change your own admin access' });
  }
  if (target.role === 'admin' && newRole === 'member') {
    const admins = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND id != ?`).get(target.id).n;
    if (!admins) return res.status(400).json({ error: 'There must be at least one admin' });
  }
  db.prepare('UPDATE users SET role = ?, position_id = ? WHERE id = ?')
    .run(newRole, newPositionId, target.id);
  let pin;
  if (req.body?.new_pin) {
    pin = newPin();
    db.prepare('UPDATE users SET pin = ? WHERE id = ?').run(pin, target.id);
  }
  res.json({ ok: true, pin });
});

router.delete('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'You cannot remove yourself' });
  if (target.role === 'admin') {
    const admins = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND id != ?`).get(target.id).n;
    if (!admins) return res.status(400).json({ error: 'There must be at least one admin' });
  }
  // Time entries and hour requests cascade with the user; the timesheet history
  // for a removed person goes with them.
  db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
  events.broadcast('users', {});
  events.broadcast('shifts', {});
  res.json({ ok: true });
});

module.exports = router;
