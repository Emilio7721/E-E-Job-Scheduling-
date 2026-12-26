const TZ = process.env.APP_TZ || 'America/New_York';

// Building a date formatter is ~50x slower than using one, and a timesheet
// formats thousands of timestamps — so each distinct format is built once.
const formatters = new Map();
function format(date, locale, opts) {
  const key = locale + JSON.stringify(opts);
  let f = formatters.get(key);
  if (!f) formatters.set(key, f = new Intl.DateTimeFormat(locale, { timeZone: TZ, ...opts }));
  return f.format(date instanceof Date ? date : new Date(date));
}

const LOCAL_DATE = { year: 'numeric', month: '2-digit', day: '2-digit' };
const LOCAL_TIME = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

// A shift is stored in UTC but a workday or an unavailability is a local
// wall-clock thing, so convert to the company's timezone before comparing.
function localParts(iso) {
  const d = new Date(iso);
  const [h, m] = format(d, 'en-GB', LOCAL_TIME).split(':').map(Number);
  return { date: format(d, 'en-CA', LOCAL_DATE), min: h * 60 + m };
}

function todayLocal() {
  return format(new Date(), 'en-CA', LOCAL_DATE);
}

// created_at comes from SQLite's datetime('now'): naive UTC, no zone marker.
// Pin the zone on before any date maths or it reads as local time.
function utcIso(stamp) {
  const s = String(stamp || '').trim();
  return !s || s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
}

// Calendar-date arithmetic on plain YYYY-MM-DD strings, free of time zones.
function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekStart(date) { // the Monday of that week
  return addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
}

function weekEnd(monday) {
  return addDays(monday, 6);
}

function weekDays(monday) {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

function fmtShiftTime(iso) {
  return format(iso, 'en-US', {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function fmtStamp(iso, opts) {
  return format(iso, 'en-US', opts);
}

/* -------------------------------- time clock -------------------------------- */

/* California meal periods and overtime — fixed by law, deliberately not
   configurable. Labor Code §512: a workday of more than five hours owes one
   unpaid 30-minute meal period, and a workday of more than ten hours owes a
   second. Meal periods are unpaid and are not hours worked, so overtime is
   figured on the paid time that remains. §510: over 8 hours in a workday pays
   1.5x and over 12 pays 2x; over 40 straight-time hours in a workweek pays
   1.5x; the seventh consecutive day of a workweek pays 1.5x for the first
   eight hours and 2x beyond that. */
const HOUR_MS = 3600000;
const CA_MEAL_MS = 30 * 60000;
const CA_RULE = {
  firstMealAfterMs: 5 * HOUR_MS,
  secondMealAfterMs: 10 * HOUR_MS,
  mealMs: CA_MEAL_MS,
  dailyOtAfterMs: 8 * HOUR_MS,
  dailyDoubleAfterMs: 12 * HOUR_MS,
  weeklyOtAfterMs: 40 * HOUR_MS,
};

function caMealMs(workedMs) {
  if (workedMs > CA_RULE.secondMealAfterMs) return 2 * CA_MEAL_MS;
  if (workedMs > CA_RULE.firstMealAfterMs) return CA_MEAL_MS;
  return 0;
}

// Buckets finished entries by { user, local day } with worked/break/paid time.
function summariseDays(entries) {
  const days = new Map();
  for (const e of entries) {
    if (!e.clock_out) continue;
    const date = localParts(e.clock_in).date;
    const key = `${e.user_id}|${date}`;
    const day = days.get(key) || { user_id: e.user_id, user_name: e.user_name, date, workedMs: 0, entries: [] };
    day.workedMs += new Date(e.clock_out) - new Date(e.clock_in);
    day.entries.push(e);
    days.set(key, day);
  }
  for (const day of days.values()) {
    day.breakMs = caMealMs(day.workedMs);
    day.paidMs = Math.max(0, day.workedMs - day.breakMs);
  }
  return days;
}

// Splits a person's days into regular / 1.5x / 2x under the California rules
// above. Days must be for one person; order does not matter.
function caOvertime(days) {
  const byWeek = new Map();
  for (const day of days) {
    const week = weekStart(day.date);
    if (!byWeek.has(week)) byWeek.set(week, []);
    byWeek.get(week).push(day);
  }
  const total = { regularMs: 0, ot15Ms: 0, ot20Ms: 0 };
  for (const week of byWeek.values()) {
    week.sort((a, b) => a.date.localeCompare(b.date));
    // A seventh consecutive worked day only exists if all seven were worked.
    const seventh = week.length === 7 ? week[6].date : null;
    let regularMs = 0;
    for (const day of week) {
      const paid = day.paidMs;
      if (day.date === seventh) {
        total.ot15Ms += Math.min(paid, CA_RULE.dailyOtAfterMs);
        total.ot20Ms += Math.max(0, paid - CA_RULE.dailyOtAfterMs);
        continue;
      }
      total.ot20Ms += Math.max(0, paid - CA_RULE.dailyDoubleAfterMs);
      total.ot15Ms += Math.max(0, Math.min(paid, CA_RULE.dailyDoubleAfterMs) - CA_RULE.dailyOtAfterMs);
      regularMs += Math.min(paid, CA_RULE.dailyOtAfterMs);
    }
    // Straight-time hours past 40 in the week move to 1.5x.
    const overWeek = Math.max(0, regularMs - CA_RULE.weeklyOtAfterMs);
    total.ot15Ms += overWeek;
    total.regularMs += regularMs - overWeek;
  }
  return total;
}

const TIME_ENTRY_QUERY = `
  SELECT t.*, u.name AS user_name, u.color AS user_color,
         s.title AS shift_title, v.name AS venue_name, r.name AS role_name
  FROM time_entries t
  JOIN users u ON u.id = t.user_id
  LEFT JOIN shifts s ON s.id = t.shift_id
  LEFT JOIN venues v ON v.id = t.venue_id
  LEFT JOIN roles r ON r.id = t.role_id
`;

module.exports = {
  TZ, format, localParts, todayLocal, utcIso, addDays, weekStart, weekEnd, weekDays,
  fmtShiftTime, fmtStamp, HOUR_MS, CA_RULE, summariseDays, caOvertime, TIME_ENTRY_QUERY,
};
