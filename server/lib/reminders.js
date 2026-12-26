const { db } = require('./db');
const { notify } = require('./notify');
const { fmtShiftTime } = require('./time');

const SHIFT_QUERY = `
  SELECT s.*, v.name AS venue_name, v.address AS venue_address, v.color AS venue_color,
         r.name AS role_name, a.name AS attire_name, a.color AS attire_color,
         a.description AS attire_description
  FROM shifts s
  LEFT JOIN venues v ON v.id = s.venue_id
  LEFT JOIN roles r ON r.id = s.role_id
  LEFT JOIN attire a ON a.id = s.attire_id
`;

// Everyone still on a job hears about it an hour before it starts. The sweep
// runs every minute and stamps reminded_at so a job is only ever announced once
// (moving the start time clears the stamp and re-arms it).
const REMINDER_LEAD_MS = 60 * 60 * 1000;

async function sendShiftReminders() {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const horizon = new Date(now + REMINDER_LEAD_MS).toISOString();
  // Stamped first, so two sweeps running at once can't both announce a job.
  const due = (await db.all(
    'UPDATE shifts SET reminded_at = ? WHERE reminded_at IS NULL AND starts_at > ? AND starts_at <= ? RETURNING id', nowIso, nowIso, horizon
  )).map((r) => r.id);
  if (!due.length) return;

  for (const shift of await db.all(`${SHIFT_QUERY} WHERE s.id = ANY(?::bigint[])`, due)) {
    const assignees = (await db.all(
      `SELECT user_id FROM shift_assignees WHERE shift_id = ? AND status != 'declined'`, shift.id
    )).map((r) => r.user_id);
    const mins = Math.max(1, Math.round((new Date(shift.starts_at) - now) / 60000));
    await notify(assignees, {
      title: `Starts ${mins >= 55 ? 'in 1 hour' : `in ${mins} min`}: ${shift.title}`,
      body: `${fmtShiftTime(shift.starts_at)}${shift.venue_name ? ' @ ' + shift.venue_name : ''}${shift.role_name ? ' · ' + shift.role_name : ''}`,
      url: '/#/schedule',
      category: 'reminders',
    });
  }
}

module.exports = { SHIFT_QUERY, sendShiftReminders };
