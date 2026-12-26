const crypto = require('node:crypto');
const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { localParts, todayLocal, utcIso, weekStart, weekEnd, weekDays } = require('../lib/time');
const { savePhoto, sendStored } = require('../lib/uploads');
const { cleanPositionIds } = require('../lib/positions');
const { buildChecklistWeekPdf } = require('../lib/checklist-pdf');
const events = require('../lib/events');

/* -------------------------------- checklists -------------------------------- */
/* A checklist hangs off a venue, so every job there carries it, and the leads
   holding one of its positions fill it fresh each shift. */

const CHECK_FIELD_TYPES = new Set(['section', 'note', 'check', 'datetime', 'photo', 'scale', 'signature']);

// Field specs are authored client-side; keep only what we understand so a bad
// payload can't smuggle extra keys into the stored JSON.
function cleanFields(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const f of raw.slice(0, 200)) {
    const type = String(f?.type || '');
    if (!CHECK_FIELD_TYPES.has(type)) continue;
    const label = String(f?.label ?? '').trim().slice(0, 300);
    if (!label && type !== 'note') continue;
    out.push({
      id: String(f.id || `f${out.length + 1}-${crypto.randomBytes(3).toString('hex')}`).slice(0, 40),
      type,
      label,
      description: String(f?.description ?? '').trim().slice(0, 2000),
      // Section headers and notes have nothing to answer, so they are never required.
      required: type === 'section' || type === 'note' ? false : f?.required !== false,
    });
  }
  return out;
}

function shapeChecklist(row) {
  return {
    ...row,
    fields: JSON.parse(row.fields || '[]'),
    positions: JSON.parse(row.positions || '[]'),
  };
}

// A member sees a checklist when their position is on its list; admins see all.
function canFillChecklist(user, list) {
  if (user.role === 'admin') return true;
  return !!user.position_id && list.positions.includes(user.position_id);
}

const submissionDay = (stamp) => localParts(utcIso(stamp)).date;

// Anything unparseable falls back to the week we are in now, so a hand-edited
// URL lands somewhere sensible rather than erroring.
function askedWeek(raw) {
  const s = String(raw || '');
  return weekStart(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : todayLocal());
}

function shapeSubmission(row) {
  const day = submissionDay(row.created_at);
  return {
    ...row,
    week: weekStart(day),
    day,
    answers: JSON.parse(row.answers || '{}'),
    photos: Object.keys(JSON.parse(row.photos || '{}')), // paths stay server-side
  };
}

// A UTC window that certainly contains the local week, give or take a day at
// each end. SQL narrows the rows; the exact local-week test happens in JS.
function weekWindow(week) {
  const stamp = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
  const from = new Date(`${week}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 1);
  const to = new Date(`${weekEnd(week)}T00:00:00Z`);
  to.setUTCDate(to.getUTCDate() + 2);
  return [stamp(from), stamp(to)];
}

const SUBMISSION_QUERY = `
  SELECT s.*, u.name AS user_name, u.color AS user_color,
         sh.title AS shift_title, sh.starts_at AS shift_starts_at
  FROM checklist_submissions s
  LEFT JOIN users u ON u.id = s.user_id
  LEFT JOIN shifts sh ON sh.id = s.shift_id
  WHERE s.checklist_id = ANY(?::bigint[])
    AND s.created_at >= ? AND s.created_at < ?
  ORDER BY s.created_at DESC`;

// Raw rows around a week, newest first, grouped by checklist.
const weekRows = async (lists, week) => Map.groupBy(
  await db.all(SUBMISSION_QUERY, lists.map((c) => c.id), ...weekWindow(week)), (s) => s.checklist_id
);
// One checklist's local week, newest first.
async function weekSubmissions(checklist, week) {
  return ((await weekRows([checklist], week)).get(checklist.id) || []).map(shapeSubmission).filter((s) => s.week === week);
}

const CHECKLIST_QUERY = `
  SELECT c.*, v.name AS venue_name,
         (SELECT COUNT(*) FROM checklist_submissions s WHERE s.checklist_id = c.id) AS submission_count
  FROM checklists c
  LEFT JOIN venues v ON v.id = c.venue_id
  WHERE c.archived = 0
  ORDER BY v.name NULLS FIRST, c.title`;

router.get('/api/checklists', requireAuth, async (req, res) => {
  const all = (await db.all(CHECKLIST_QUERY)).map(shapeChecklist);
  const visible = req.user.role === 'admin'
    ? all
    : all.filter((c) => c.published && canFillChecklist(req.user, c));
  res.json({ checklists: visible });
});

router.post('/api/checklists', requireAuth, requireAdmin, async (req, res) => {
  const { title, venue_id = null, fields = [], positions = [], published = true } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Checklist title is required' });
  const venue = venue_id ? await db.get('SELECT id FROM venues WHERE id = ?', Number(venue_id)) : null;
  if (venue_id && !venue) return res.status(400).json({ error: 'Unknown venue' });
  const newId = await db.insert('INSERT INTO checklists (title, venue_id, fields, positions, published, created_by) VALUES (?, ?, ?, ?, ?, ?)', title.trim(), venue?.id ?? null,
    JSON.stringify(cleanFields(fields)), JSON.stringify(await cleanPositionIds(positions)),
    published ? 1 : 0, req.user.id
  );
  events.broadcast('checklists', {});
  res.json({ checklist: shapeChecklist(await db.get('SELECT * FROM checklists WHERE id = ?', newId)) });
});

router.patch('/api/checklists/:id', requireAuth, requireAdmin, async (req, res) => {
  const list = await db.get('SELECT * FROM checklists WHERE id = ? AND archived = 0', Number(req.params.id));
  if (!list) return res.status(404).json({ error: 'Checklist not found' });
  const { title = list.title, venue_id, fields, positions, published } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Checklist title is required' });
  let venueId = list.venue_id;
  if (venue_id !== undefined) {
    venueId = venue_id ? Number(venue_id) : null;
    if (venueId && !await db.get('SELECT 1 FROM venues WHERE id = ?', venueId)) {
      return res.status(400).json({ error: 'Unknown venue' });
    }
  }
  await db.run('UPDATE checklists SET title = ?, venue_id = ?, fields = ?, positions = ?, published = ? WHERE id = ?', title.trim(),
    venueId,
    fields === undefined ? list.fields : JSON.stringify(cleanFields(fields)),
    positions === undefined ? list.positions : JSON.stringify(await cleanPositionIds(positions)),
    published === undefined ? list.published : (published ? 1 : 0),
    list.id
  );
  events.broadcast('checklists', {});
  res.json({ checklist: shapeChecklist(await db.get('SELECT * FROM checklists WHERE id = ?', list.id)) });
});

router.delete('/api/checklists/:id', requireAuth, requireAdmin, async (req, res) => {
  await db.run('UPDATE checklists SET archived = 1 WHERE id = ?', Number(req.params.id));
  events.broadcast('checklists', {});
  res.json({ ok: true });
});

// Everything due on one shift: the venue's published checklists, plus whether
// this person has already turned each one in for that shift.
router.get('/api/shifts/:id/checklists', requireAuth, async (req, res) => {
  const shift = await db.get('SELECT * FROM shifts WHERE id = ?', Number(req.params.id));
  if (!shift) return res.status(404).json({ error: 'Job not found' });
  const lists = (await db.all(CHECKLIST_QUERY)).map(shapeChecklist)
    .filter((c) => c.published && c.venue_id && c.venue_id === shift.venue_id)
    .filter((c) => canFillChecklist(req.user, c));
  const done = await db.all(`
    SELECT s.checklist_id, s.id, s.created_at, u.name AS user_name
    FROM checklist_submissions s
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.shift_id = ?`, shift.id);
  res.json({
    checklists: lists.map((c) => ({
      ...c,
      submissions: done.filter((d) => d.checklist_id === c.id),
    })),
  });
});

// Every checklist alongside what came in during one week — the admin's Monday
// morning view of who filled what.
router.get('/api/checklists/weekly', requireAuth, requireAdmin, async (req, res) => {
  const week = askedWeek(req.query.week);
  const lists = (await db.all(CHECKLIST_QUERY)).map(shapeChecklist);
  const byList = await weekRows(lists, week);
  res.json({
    week,
    week_end: weekEnd(week),
    days: weekDays(week),
    checklists: lists.map((c) => ({
      ...c,
      // The list view only counts them, so the answers stay behind.
      submissions: (byList.get(c.id) || []).map(shapeSubmission).filter((s) => s.week === week).map(({ answers, photos, ...rest }) => rest),
    })),
  });
});

router.get('/api/checklists/:id/submissions', requireAuth, requireAdmin, async (req, res) => {
  const list = await db.get('SELECT c.*, v.name AS venue_name FROM checklists c LEFT JOIN venues v ON v.id = c.venue_id WHERE c.id = ?', Number(req.params.id));
  if (!list) return res.status(404).json({ error: 'Checklist not found' });

  // Weeks that actually hold something — one cheap column over the whole
  // history — plus the current one, so the pager always has somewhere to land.
  const counts = new Map([[weekStart(todayLocal()), 0]]);
  for (const row of await db.all('SELECT created_at FROM checklist_submissions WHERE checklist_id = ?', list.id)) {
    const wk = weekStart(submissionDay(row.created_at));
    counts.set(wk, (counts.get(wk) || 0) + 1);
  }
  const weeks = [...counts]
    .map(([wk, count]) => ({ week: wk, count }))
    .sort((a, b) => b.week.localeCompare(a.week));

  const week = req.query.week === undefined ? weeks[0].week : askedWeek(req.query.week);
  res.json({
    checklist: shapeChecklist(list),
    week,
    week_end: weekEnd(week),
    days: weekDays(week),
    weeks,
    submissions: await weekSubmissions(list, week),
  });
});

router.post('/api/checklists/:id/submit', requireAuth, async (req, res) => {
  const row = await db.get('SELECT * FROM checklists WHERE id = ? AND archived = 0', Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Checklist not found' });
  const list = shapeChecklist(row);
  if (!list.published) return res.status(400).json({ error: 'This checklist is not published yet' });
  if (!canFillChecklist(req.user, list)) return res.status(403).json({ error: 'This checklist is not assigned to your position' });

  const { shift_id = null, answers = {} } = req.body || {};
  let shiftId = null;
  if (shift_id) {
    const shift = await db.get('SELECT * FROM shifts WHERE id = ?', Number(shift_id));
    if (!shift) return res.status(400).json({ error: 'Unknown job' });
    if (shift.venue_id !== list.venue_id) return res.status(400).json({ error: 'That job is at a different venue' });
    shiftId = shift.id;
  }

  const clean = {};
  const photos = {};
  for (const field of list.fields) {
    if (field.type === 'section' || field.type === 'note') continue;
    const value = answers[field.id];
    const missing = value === undefined || value === null || value === '';
    if (missing) {
      if (field.required) return res.status(400).json({ error: `"${field.label}" still needs an answer` });
      continue;
    }
    if (field.type === 'check') {
      if (value !== 'yes' && value !== 'na') return res.status(400).json({ error: `"${field.label}" has an invalid answer` });
      clean[field.id] = value;
    } else if (field.type === 'scale') {
      const n = Math.round(Number(value));
      if (!Number.isFinite(n) || n < 1 || n > 10) return res.status(400).json({ error: `"${field.label}" must be between 1 and 10` });
      clean[field.id] = n;
    } else if (field.type === 'datetime') {
      const when = new Date(value);
      if (Number.isNaN(when.getTime())) return res.status(400).json({ error: `"${field.label}" needs a valid date and time` });
      clean[field.id] = when.toISOString();
    } else if (field.type === 'signature') {
      clean[field.id] = String(value).slice(0, 400_000);
    } else if (field.type === 'photo') {
      const saved = await savePhoto(value, 'checklist', res);
      if (saved === false) return;
      if (saved) photos[field.id] = saved;
    }
  }

  const newId = await db.insert('INSERT INTO checklist_submissions (checklist_id, shift_id, user_id, answers, photos) VALUES (?, ?, ?, ?, ?)', list.id, shiftId, req.user.id, JSON.stringify(clean), JSON.stringify(photos));

  events.broadcast('checklists', {});
  res.json({ ok: true, submission_id: newId });
});

router.get('/api/checklists/submissions/:sid/photo/:fieldId', requireAuth, async (req, res) => {
  const sub = await db.get('SELECT * FROM checklist_submissions WHERE id = ?', Number(req.params.sid));
  if (!sub) return res.status(404).end();
  if (req.user.role !== 'admin' && sub.user_id !== req.user.id) return res.status(403).end();
  const stored = JSON.parse(sub.photos || '{}')[req.params.fieldId];
  if (!await sendStored(res, stored, 'image/jpeg', { 'Cache-Control': 'private, max-age=86400' })) res.status(404).end();
});

// One checklist's week, or every checklist's week when no id is given.
router.get('/api/checklists/weekly/pdf', requireAuth, requireAdmin, async (req, res) => {
  const week = askedWeek(req.query.week);
  const only = req.query.checklist ? Number(req.query.checklist) : null;
  const lists = (await db.all(CHECKLIST_QUERY)).map(shapeChecklist)
    .filter((c) => !only || c.id === only);
  if (!lists.length) return res.status(404).json({ error: 'Checklist not found' });

  const byList = await weekRows(lists, week);
  const sections = lists.map((list) => ({
    title: list.title,
    venue: list.venue_name,
    fields: list.fields,
    // The PDF embeds the photos, so it needs the paths shapeSubmission drops.
    submissions: (byList.get(list.id) || [])
      .map((row) => ({ ...shapeSubmission(row), photoPaths: JSON.parse(row.photos || '{}') }))
      .filter((s) => s.week === week),
  }));

  const title = only ? lists[0].title : 'Checklists - Weekly Record';
  try {
    const bytes = await buildChecklistWeekPdf(sections, { week, title });
    const slug = `${only ? lists[0].title : 'all-checklists'}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${slug || 'checklists'}-week-of-${week}.pdf"`);
    res.send(bytes);
  } catch (err) {
    console.error('checklist week pdf', err);
    res.status(500).json({ error: 'That PDF could not be built' });
  }
});

module.exports = router;
