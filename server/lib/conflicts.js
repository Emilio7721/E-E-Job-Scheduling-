const { db } = require('./db');
const { localParts, addDays } = require('./time');

// Every local day a shift touches, with the minute range it occupies that day.
function shiftDaySlices(startsAt, endsAt) {
  const start = localParts(startsAt);
  const end = localParts(endsAt);
  if (start.date === end.date) return [{ date: start.date, from: start.min, to: Math.max(end.min, start.min + 1) }];
  const slices = [{ date: start.date, from: start.min, to: 1440 }];
  for (let date = addDays(start.date, 1); date < end.date && slices.length <= 14; date = addDays(date, 1)) {
    slices.push({ date, from: 0, to: 1440 });
  }
  slices.push({ date: end.date, from: 0, to: Math.max(end.min, 1) });
  return slices;
}

// Returns a list of human-readable clashes for the given people. The whole
// group is checked in one pass, so ticking through a 100-person picker costs
// the same handful of queries as checking one name.
function conflictsFor(userIds, startsAt, endsAt, ignoreShiftId = null) {
  const ids = JSON.stringify(userIds.map(Number));
  const first = (rows) => {
    const map = new Map();
    for (const r of rows) if (!map.has(r.user_id)) map.set(r.user_id, r);
    return map;
  };

  // Already working somewhere else at the same time?
  const booked = first(db.prepare(`
    SELECT a.user_id, s.title, v.name AS venue_name
    FROM shifts s
    JOIN shift_assignees a ON a.shift_id = s.id
    LEFT JOIN venues v ON v.id = s.venue_id
    WHERE a.user_id IN (SELECT value FROM json_each(?)) AND a.status != 'declined'
      AND s.id != COALESCE(?, -1)
      AND s.starts_at < ? AND s.ends_at > ?
    ORDER BY s.starts_at
  `).all(ids, ignoreShiftId, endsAt, startsAt));

  // Marked unavailable for any part of it?
  const away = first(shiftDaySlices(startsAt, endsAt).flatMap((slice) => db.prepare(`
    SELECT user_id, date, all_day FROM unavailability
    WHERE user_id IN (SELECT value FROM json_each(?)) AND date = ?
      AND (all_day = 1 OR (start_min < ? AND end_min > ?))
  `).all(ids, slice.date, slice.to, slice.from)));

  const names = new Map(db.prepare(
    'SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))'
  ).all(ids).map((u) => [u.id, u.name]));

  const out = [];
  for (const userId of userIds.map(Number)) {
    const name = names.get(userId);
    if (!name) continue;
    const clash = booked.get(userId);
    const block = away.get(userId);
    if (clash) {
      out.push({
        user_id: userId, kind: 'shift',
        message: `${name} is already on "${clash.title}"${clash.venue_name ? ` at ${clash.venue_name}` : ''} at that time`,
      });
    } else if (block) {
      out.push({
        user_id: userId, kind: 'unavailable',
        message: `${name} marked themselves unavailable on ${block.date}${block.all_day ? ' (all day)' : ''}`,
      });
    }
  }
  return out;
}

module.exports = { conflictsFor };
