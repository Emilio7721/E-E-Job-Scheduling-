const router = require('express').Router();
const { db, tx } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { SHIFT_QUERY } = require('../lib/reminders');
const { conflictsFor } = require('../lib/conflicts');
const { notify, adminIds } = require('../lib/notify');
const { fmtShiftTime } = require('../lib/time');
const events = require('../lib/events');

/* --------------------------------- shifts --------------------------------- */

// Attaches the crew to every job in one query, rather than one query per job.
function withAssignees(shifts) {
  const byShift = new Map(shifts.map((s) => [s.id, []]));
  const rows = db.prepare(`
    SELECT a.shift_id, u.id, u.name, u.color, a.status
    FROM shift_assignees a JOIN users u ON u.id = a.user_id
    WHERE a.shift_id IN (SELECT value FROM json_each(?)) ORDER BY u.name
  `).all(JSON.stringify([...byShift.keys()]));
  for (const { shift_id, ...person } of rows) byShift.get(shift_id).push(person);
  return shifts.map((s) => ({ ...s, assignees: byShift.get(s.id) }));
}
const shiftWithAssignees = (shift) => withAssignees([shift])[0];

router.get('/api/shifts', requireAuth, (req, res) => {
  const { from, to, mine } = req.query;
  let sql = SHIFT_QUERY + ' WHERE 1=1';
  const params = [];
  if (from) { sql += ' AND s.ends_at >= ?'; params.push(from); }
  if (to) { sql += ' AND s.starts_at < ?'; params.push(to); }
  if (mine === '1') {
    sql += ' AND s.id IN (SELECT shift_id FROM shift_assignees WHERE user_id = ?)';
    params.push(req.user.id);
  }
  sql += ' ORDER BY s.starts_at';
  const shifts = withAssignees(db.prepare(sql).all(...params));
  res.json({ shifts });
});

router.get('/api/shifts/:id/changes', requireAuth, (req, res) => {
  const changes = db.prepare(`
    SELECT c.summary, c.created_at, u.name AS user_name
    FROM shift_changes c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.shift_id = ? ORDER BY c.id DESC LIMIT 50
  `).all(Number(req.params.id));
  res.json({ changes });
});

// Lets the schedule form warn before anyone tries to save a clashing job.
router.post('/api/shifts/check-conflicts', requireAuth, requireAdmin, (req, res) => {
  const { assignee_ids = [], starts_at, ends_at, shift_id = null } = req.body || {};
  if (!starts_at || !ends_at) return res.json({ conflicts: [] });
  res.json({ conflicts: conflictsFor(assignee_ids, starts_at, ends_at, shift_id) });
});

router.post('/api/shifts', requireAuth, requireAdmin, (req, res) => {
  const { title, venue_id = null, role_id = null, attire_id = null, starts_at, ends_at, notes = '', assignee_ids = [] } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Job title is required' });
  if (!starts_at || !ends_at || new Date(ends_at) <= new Date(starts_at)) {
    return res.status(400).json({ error: 'Valid start and end times are required' });
  }
  const clashes = conflictsFor(assignee_ids, starts_at, ends_at);
  if (clashes.length) return res.status(409).json({ error: 'Scheduling conflict', conflicts: clashes });

  const shiftId = tx(() => {
    const info = db.prepare('INSERT INTO shifts (title, venue_id, role_id, attire_id, starts_at, ends_at, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(title.trim(), venue_id, role_id, attire_id, starts_at, ends_at, notes.trim(), req.user.id);
    const addAssignee = db.prepare('INSERT OR IGNORE INTO shift_assignees (shift_id, user_id) VALUES (?, ?)');
    for (const uid of assignee_ids) addAssignee.run(Number(info.lastInsertRowid), uid);
    return Number(info.lastInsertRowid);
  });

  const shift = shiftWithAssignees(db.prepare(SHIFT_QUERY + ' WHERE s.id = ?').get(shiftId));
  events.broadcast('shifts', {});
  notify(assignee_ids.filter((id) => id !== req.user.id), {
    title: `New job: ${shift.title}`,
    body: `${fmtShiftTime(shift.starts_at)}${shift.venue_name ? ' @ ' + shift.venue_name : ''}`,
    url: '/#/schedule',
    category: 'jobs',
  });
  res.json({ shift });
});

router.patch('/api/shifts/:id', requireAuth, requireAdmin, (req, res) => {
  const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(Number(req.params.id));
  if (!shift) return res.status(404).json({ error: 'Job not found' });
  const {
    title = shift.title, venue_id = shift.venue_id, role_id = shift.role_id,
    attire_id = shift.attire_id,
    starts_at = shift.starts_at, ends_at = shift.ends_at, notes = shift.notes, assignee_ids,
  } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Job title is required' });
  if (new Date(ends_at) <= new Date(starts_at)) return res.status(400).json({ error: 'End time must be after start time' });

  // Only re-check people who are newly added, or everyone if the time moved.
  const beforeRows = db.prepare('SELECT user_id, status FROM shift_assignees WHERE shift_id = ?').all(shift.id);
  const before = beforeRows.map((r) => r.user_id);
  const timeMoved = starts_at !== shift.starts_at || ends_at !== shift.ends_at;
  const nextAssignees = Array.isArray(assignee_ids) ? assignee_ids : before;
  const toCheck = timeMoved ? nextAssignees : nextAssignees.filter((id) => !before.includes(id));
  const clashes = conflictsFor(toCheck, starts_at, ends_at, shift.id);
  if (clashes.length) return res.status(409).json({ error: 'Scheduling conflict', conflicts: clashes });

  let added = [];
  let removed = [];
  let reconfirming = [];
  let updated;
  tx(() => {
    db.prepare(`UPDATE shifts SET title = ?, venue_id = ?, role_id = ?, attire_id = ?, starts_at = ?, ends_at = ?, notes = ?,
        reminded_at = CASE WHEN starts_at != ? THEN NULL ELSE reminded_at END,
        updated_at = datetime('now') WHERE id = ?`)
      .run(title.trim(), venue_id, role_id, attire_id, starts_at, ends_at, notes.trim(), starts_at, shift.id);

    if (Array.isArray(assignee_ids)) {
      added = assignee_ids.filter((id) => !before.includes(id));
      removed = before.filter((id) => !assignee_ids.includes(id));
      // Touch only the rows that actually changed, so everyone who stays on the
      // job keeps the answer they already gave.
      const dropAssignee = db.prepare('DELETE FROM shift_assignees WHERE shift_id = ? AND user_id = ?');
      for (const uid of removed) dropAssignee.run(shift.id, uid);
      const addAssignee = db.prepare('INSERT OR IGNORE INTO shift_assignees (shift_id, user_id) VALUES (?, ?)');
      for (const uid of added) addAssignee.run(shift.id, uid);
    }

    const after = db.prepare(SHIFT_QUERY + ' WHERE s.id = ?').get(shift.id);

    // Editing the notes, title, job or attire is just extra detail on a job people
    // already said yes to — only moving when or where it happens is a different
    // commitment, so that is the one case where we ask them to confirm again.
    const needsReconfirm = timeMoved || shift.venue_id !== after.venue_id;
    reconfirming = needsReconfirm
      ? beforeRows.filter((r) => r.status === 'accepted' && !removed.includes(r.user_id)).map((r) => r.user_id)
      : [];
    if (reconfirming.length) {
      const reset = db.prepare(`UPDATE shift_assignees SET status = 'pending' WHERE shift_id = ? AND user_id = ?`);
      for (const uid of reconfirming) reset.run(shift.id, uid);
    }

    updated = shiftWithAssignees(after);

    // Keep a plain-language history so staff can see what an admin changed.
    const history = [];
    if (shift.title !== updated.title) history.push(`Title changed to "${updated.title}"`);
    if (timeMoved) history.push(`Time changed to ${fmtShiftTime(updated.starts_at)} – ${fmtShiftTime(updated.ends_at)}`);
    if (shift.venue_id !== updated.venue_id) history.push(`Venue changed to ${updated.venue_name || 'none'}`);
    if (shift.role_id !== updated.role_id) history.push(`Job changed to ${updated.role_name || 'none'}`);
    if (shift.attire_id !== updated.attire_id) history.push(`Attire changed to ${updated.attire_name || 'none'}`);
    if (shift.notes !== updated.notes) history.push('Notes updated');
    const nameOf = (id) => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || 'someone';
    for (const id of added) history.push(`${nameOf(id)} added to the job`);
    for (const id of removed) history.push(`${nameOf(id)} removed from the job`);
    if (reconfirming.length) {
      history.push(reconfirming.length === 1
        ? `${nameOf(reconfirming[0])} was asked to confirm the new time or venue`
        : `${reconfirming.length} people were asked to confirm the new time or venue`);
    }
    const logChange = db.prepare('INSERT INTO shift_changes (shift_id, user_id, summary) VALUES (?, ?, ?)');
    for (const line of history) logChange.run(shift.id, req.user.id, line);
  });

  events.broadcast('shifts', {});
  const kept = Array.isArray(assignee_ids) ? assignee_ids.filter((id) => before.includes(id)) : before;

  // People already on the job only hear about it when something really changed.
  const changes = [];
  if (shift.title !== updated.title) changes.push('title');
  if (shift.starts_at !== updated.starts_at || shift.ends_at !== updated.ends_at) changes.push('time');
  if (shift.venue_id !== updated.venue_id) changes.push('venue');
  if (shift.role_id !== updated.role_id) changes.push('job');
  if (shift.attire_id !== updated.attire_id) changes.push('attire');
  if (shift.notes !== updated.notes) changes.push('notes');

  // Being put on a job that already exists is not the same as a job being
  // created, and it is easy to miss among the rest of the crew's chatter — so it
  // says so plainly, names the venue and the job, and asks for the reply it
  // needs. (A brand-new job says "New job" from the POST route above.)
  const addedBody = [
    fmtShiftTime(updated.starts_at),
    updated.venue_name ? `@ ${updated.venue_name}` : '',
    updated.role_name ? `· ${updated.role_name}` : '',
  ].filter(Boolean).join(' ');
  notify(added.filter((id) => id !== req.user.id), {
    title: `You've been added: ${updated.title}`,
    body: `${addedBody} — open the job to accept or decline`,
    url: '/#/schedule',
    category: 'jobs',
  });
  if (changes.length) {
    // People who have to answer again get told why; everyone else just gets the news.
    const reask = kept.filter((id) => reconfirming.includes(id) && id !== req.user.id);
    const fyi = kept.filter((id) => !reconfirming.includes(id) && id !== req.user.id);
    const when = `${fmtShiftTime(updated.starts_at)}${updated.venue_name ? ' @ ' + updated.venue_name : ''}`;
    notify(reask, {
      title: `Please confirm again: ${updated.title}`,
      body: `The ${changes.includes('time') ? 'time' : 'venue'} changed — ${when}`,
      url: '/#/schedule',
      category: 'jobs',
    });
    notify(fyi, {
      title: `Job updated (${changes.join(', ')}): ${updated.title}`,
      body: `${when} — you are still on this job`,
      url: '/#/schedule',
      category: 'jobs',
    });
  }
  notify(removed.filter((id) => id !== req.user.id), {
    title: `You were taken off: ${updated.title}`,
    body: fmtShiftTime(updated.starts_at),
    url: '/#/schedule',
    category: 'jobs',
  });
  res.json({ shift: updated });
});

router.delete('/api/shifts/:id', requireAuth, requireAdmin, (req, res) => {
  const shift = db.prepare(SHIFT_QUERY + ' WHERE s.id = ?').get(Number(req.params.id));
  if (!shift) return res.status(404).json({ error: 'Job not found' });
  const assignees = db.prepare('SELECT user_id FROM shift_assignees WHERE shift_id = ?').all(shift.id).map((r) => r.user_id);
  db.prepare('DELETE FROM shifts WHERE id = ?').run(shift.id);
  events.broadcast('shifts', {});
  notify(assignees.filter((id) => id !== req.user.id), {
    title: `Job cancelled: ${shift.title}`,
    body: fmtShiftTime(shift.starts_at),
    url: '/#/schedule',
    category: 'jobs',
  });
  res.json({ ok: true });
});

router.post('/api/shifts/:id/respond', requireAuth, (req, res) => {
  const { status } = req.body || {};
  if (!['accepted', 'declined'].includes(status)) return res.status(400).json({ error: 'Invalid response' });
  const shiftId = Number(req.params.id);
  const row = db.prepare('SELECT 1 FROM shift_assignees WHERE shift_id = ? AND user_id = ?').get(shiftId, req.user.id);
  if (!row) return res.status(404).json({ error: 'You are not assigned to this job' });
  db.prepare('UPDATE shift_assignees SET status = ? WHERE shift_id = ? AND user_id = ?').run(status, shiftId, req.user.id);

  const shift = db.prepare(SHIFT_QUERY + ' WHERE s.id = ?').get(shiftId);
  events.broadcast('shifts', {});
  notify(adminIds(req.user.id), {
    title: `${req.user.name} ${status} a job`,
    body: `${shift.title} — ${fmtShiftTime(shift.starts_at)}`,
    url: '/#/schedule',
    category: 'admin',
  });
  res.json({ ok: true });
});

module.exports = router;
