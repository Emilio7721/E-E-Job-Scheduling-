const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin, confirmPin } = require('../lib/auth');
const {
  format, localParts, weekStart, HOUR_MS, CA_RULE, summariseDays, caOvertime, TIME_ENTRY_QUERY,
} = require('../lib/time');
const events = require('../lib/events');

router.get('/api/time/status', requireAuth, (req, res) => {
  const entry = db.prepare(TIME_ENTRY_QUERY + ' WHERE t.user_id = ? AND t.clock_out IS NULL').get(req.user.id);
  res.json({ entry: entry || null });
});

router.post('/api/time/clock-in', requireAuth, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Please clock in at the kiosk' });
  if (!confirmPin(req, res)) return;
  const open = db.prepare('SELECT id FROM time_entries WHERE user_id = ? AND clock_out IS NULL').get(req.user.id);
  if (open) return res.status(400).json({ error: 'You are already clocked in' });
  const { lat = null, lng = null, shift_id = null, venue_id = null, role_id = null, note = '' } = req.body || {};
  const info = db.prepare(
    'INSERT INTO time_entries (user_id, shift_id, venue_id, role_id, clock_in, in_lat, in_lng, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(req.user.id, shift_id || null, venue_id || null, role_id || null, new Date().toISOString(), lat, lng, String(note).slice(0, 500));
  events.broadcast('time', {});
  res.json({ entry: db.prepare(TIME_ENTRY_QUERY + ' WHERE t.id = ?').get(Number(info.lastInsertRowid)) });
});

router.post('/api/time/clock-out', requireAuth, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Please clock out at the kiosk' });
  if (!confirmPin(req, res)) return;
  const open = db.prepare('SELECT * FROM time_entries WHERE user_id = ? AND clock_out IS NULL').get(req.user.id);
  if (!open) return res.status(400).json({ error: 'You are not clocked in' });
  const { lat = null, lng = null, venue_id, role_id, mileage, note } = req.body || {};
  db.prepare(`UPDATE time_entries SET clock_out = ?, out_lat = ?, out_lng = ?,
      venue_id = COALESCE(?, venue_id), role_id = COALESCE(?, role_id),
      mileage = COALESCE(?, mileage),
      note = CASE WHEN ? != '' THEN ? ELSE note END
    WHERE id = ?`)
    .run(new Date().toISOString(), lat, lng, venue_id || null, role_id || null,
      mileage != null ? Math.max(0, Number(mileage) || 0) : null,
      String(note || '').slice(0, 500), String(note || '').slice(0, 500), open.id);
  events.broadcast('time', {});
  res.json({ entry: db.prepare(TIME_ENTRY_QUERY + ' WHERE t.id = ?').get(open.id) });
});

// Members see their own entries; admins see everyone's (optionally one user).
router.get('/api/time/entries', requireAuth, (req, res) => {
  const { from, to, user_id } = req.query;
  let sql = TIME_ENTRY_QUERY + ' WHERE 1=1';
  const params = [];
  if (req.user.role !== 'admin') { sql += ' AND t.user_id = ?'; params.push(req.user.id); }
  else if (user_id) { sql += ' AND t.user_id = ?'; params.push(Number(user_id)); }
  if (from) { sql += ' AND t.clock_in >= ?'; params.push(from); }
  if (to) { sql += ' AND t.clock_in < ?'; params.push(to); }
  sql += ' ORDER BY t.clock_in DESC LIMIT 500';
  const entries = db.prepare(sql).all(...params);
  const days = [...summariseDays(entries).values()].map(({ entries: _drop, ...rest }) => rest);
  res.json({ entries, days, breaks: CA_RULE });
});

router.patch('/api/time/entries/:id', requireAuth, requireAdmin, (req, res) => {
  const entry = db.prepare('SELECT * FROM time_entries WHERE id = ?').get(Number(req.params.id));
  if (!entry) return res.status(404).json({ error: 'Entry not found' });
  const {
    clock_in = entry.clock_in, clock_out = entry.clock_out, approved = entry.approved,
    venue_id = entry.venue_id, role_id = entry.role_id,
    mileage = entry.mileage, note = entry.note,
  } = req.body || {};
  if (clock_out && new Date(clock_out) <= new Date(clock_in)) {
    return res.status(400).json({ error: 'Clock-out must be after clock-in' });
  }
  if (approved && !clock_out) {
    return res.status(400).json({ error: 'Add a clock-out time before approving' });
  }
  db.prepare(`UPDATE time_entries SET clock_in = ?, clock_out = ?, approved = ?,
      venue_id = ?, role_id = ?, mileage = ?, note = ? WHERE id = ?`)
    .run(clock_in, clock_out, approved ? 1 : 0, venue_id || null, role_id || null,
      Math.max(0, Number(mileage) || 0), String(note || '').slice(0, 500), entry.id);
  events.broadcast('time', {});
  res.json({ ok: true });
});

// Approve (or un-approve) every finished punch a person has in a period.
router.post('/api/time/approve', requireAuth, requireAdmin, (req, res) => {
  const { user_id, from, to, approved = true } = req.body || {};
  if (!user_id || !from || !to) return res.status(400).json({ error: 'user_id, from and to are required' });
  const info = db.prepare(`
    UPDATE time_entries SET approved = ?
    WHERE user_id = ? AND clock_in >= ? AND clock_in < ? AND clock_out IS NOT NULL
  `).run(approved ? 1 : 0, Number(user_id), from, to);
  events.broadcast('time', {});
  res.json({ ok: true, changed: info.changes });
});

router.delete('/api/time/entries/:id', requireAuth, requireAdmin, (req, res) => {
  db.prepare('DELETE FROM time_entries WHERE id = ?').run(Number(req.params.id));
  events.broadcast('time', {});
  res.json({ ok: true });
});

/* The timesheet overview, column for column as Connecteam exports it: every
   employee in first-name order, their punches newest first, with the day's
   automatic unpaid break and total on the first row of each day, the week's
   total on the first row of each workweek, and the period totals on the
   person's first row. Employees with no punches still get a name row. */
const TIMESHEET_COLUMNS = [
  'First name', 'Last name', 'Type', 'Sub-job', 'Start Date', 'In', 'Start - location',
  'End Date', 'Out', 'End - location', 'Employee notes', 'Manager notes', 'Shift hours',
  'Daily Automatic Unpaid Break Hours', 'Daily total hours', 'Daily total pay (USD)',
  'Weekly total hours', 'Total work hours', 'Total paid time off hours',
  'Total Unpaid Break Hours', 'Total Paid Hours', 'Total Regular', 'Total Overtime x1.5',
  'Total Overtime x2.0', 'Total overtime', 'Total pay', 'Total unpaid time off hours',
];

router.get('/api/time/timesheet.csv', requireAuth, requireAdmin, (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: 'A pay period is required' });

  // The timesheet is a payroll record, so it is only ever produced once every
  // punch in the period has been reviewed — an unapproved or still-running
  // punch blocks the whole file rather than quietly dropping out of it.
  const open = db.prepare(
    'SELECT COUNT(*) AS n FROM time_entries WHERE clock_out IS NULL AND clock_in >= ? AND clock_in < ?'
  ).get(from, to).n;
  if (open) {
    return res.status(400).json({
      error: `${open} punch${open === 1 ? ' is' : 'es are'} still running in this pay period. Close ${open === 1 ? 'it' : 'them'} before downloading.`,
    });
  }
  const pending = db.prepare(
    'SELECT COUNT(*) AS n FROM time_entries WHERE approved = 0 AND clock_out IS NOT NULL AND clock_in >= ? AND clock_in < ?'
  ).get(from, to).n;
  if (pending) {
    return res.status(400).json({
      error: `${pending} punch${pending === 1 ? '' : 'es'} in this pay period ${pending === 1 ? 'has' : 'have'} not been approved yet. Approve everything first.`,
    });
  }

  const entries = db.prepare(
    TIME_ENTRY_QUERY + ' WHERE t.approved = 1 AND t.clock_out IS NOT NULL AND t.clock_in >= ? AND t.clock_in < ? ORDER BY t.clock_in DESC'
  ).all(from, to);
  const days = summariseDays(entries);
  const people = db.prepare('SELECT id, name FROM users').all();

  // "07/15/2026 Wed" and "05:30 PM", matching how the cells display in Excel.
  const dayCell = (iso) => {
    const md = format(iso, 'en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });
    return `${md} ${format(iso, 'en-US', { weekday: 'short' })}`;
  };
  const timeCell = (iso) => format(iso, 'en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  const hrs = (ms) => (ms / HOUR_MS).toFixed(2);
  const hrsOrBlank = (ms) => (ms ? hrs(ms) : '');
  const place = (lat, lng) => (lat == null || lng == null ? '' : `${lat.toFixed(5)}, ${lng.toFixed(5)}`);
  const csvEsc = (v) => {
    const str = String(v ?? '');
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  // First name is the first word; everything after it is the last name.
  const splitName = (name) => {
    const [first, ...rest] = String(name || '').trim().split(/\s+/);
    return [first || '', rest.join(' ')];
  };

  const rows = [TIMESHEET_COLUMNS];
  const sorted = people
    .map((u) => ({ ...u, parts: splitName(u.name) }))
    .sort((a, b) => a.parts[0].localeCompare(b.parts[0]) || a.parts[1].localeCompare(b.parts[1]));

  const entriesOf = Map.groupBy(entries, (e) => e.user_id);
  const daysOf = Map.groupBy(days.values(), (d) => d.user_id);
  for (const person of sorted) {
    const mine = entriesOf.get(person.id) || [];
    const myDays = daysOf.get(person.id) || [];
    const [firstName, lastName] = person.parts;

    if (!mine.length) {
      rows.push([firstName, lastName, ...Array(TIMESHEET_COLUMNS.length - 2).fill('')]);
      continue;
    }

    const ot = caOvertime(myDays);
    const workedMs = myDays.reduce((n, d) => n + d.workedMs, 0);
    const breakMs = myDays.reduce((n, d) => n + d.breakMs, 0);
    const paidMs = myDays.reduce((n, d) => n + d.paidMs, 0);
    const weekMs = new Map();
    for (const d of myDays) weekMs.set(weekStart(d.date), (weekMs.get(weekStart(d.date)) || 0) + d.paidMs);

    const seenDay = new Set();
    const seenWeek = new Set();
    mine.forEach((e, i) => {
      const date = localParts(e.clock_in).date;
      const week = weekStart(date);
      const day = days.get(`${person.id}|${date}`);
      const firstOfDay = !seenDay.has(date);
      const firstOfWeek = !seenWeek.has(week);
      seenDay.add(date);
      seenWeek.add(week);
      const top = i === 0;
      rows.push([
        top ? firstName : '', top ? lastName : '',
        e.venue_name || '', e.role_name || '',
        dayCell(e.clock_in), timeCell(e.clock_in), place(e.in_lat, e.in_lng),
        dayCell(e.clock_out), timeCell(e.clock_out), place(e.out_lat, e.out_lng),
        e.note || '', '',
        hrs(new Date(e.clock_out) - new Date(e.clock_in)),
        firstOfDay ? hrsOrBlank(day.breakMs) : '',
        firstOfDay ? hrs(day.paidMs) : '',
        '', // Daily total pay — the app does not hold hourly rates
        firstOfWeek ? hrs(weekMs.get(week) || 0) : '',
        top ? hrs(workedMs) : '',
        '', // Total paid time off hours
        top ? hrsOrBlank(breakMs) : '',
        top ? hrs(paidMs) : '',
        top ? hrs(ot.regularMs) : '',
        top ? hrsOrBlank(ot.ot15Ms) : '',
        top ? hrsOrBlank(ot.ot20Ms) : '',
        top ? hrsOrBlank(ot.ot15Ms + ot.ot20Ms) : '',
        '', // Total pay — the app does not hold hourly rates
        '', // Total unpaid time off hours
      ]);
    });
  }

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="timesheet-${from.slice(0, 10)}-${to.slice(0, 10)}.csv"`);
  res.send(rows.map((r) => r.map(csvEsc).join(',')).join('\r\n') + '\r\n');
});

module.exports = router;
