import { state } from './state.js';
import { dateKey } from './util.js';

export function toLocalInput(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtDur(ms) {
  const mins = Math.floor(ms / 60000);
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}

export function getLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    const timer = setTimeout(() => resolve({}), 4000);
    navigator.geolocation.getCurrentPosition(
      (pos) => { clearTimeout(timer); resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }); },
      () => { clearTimeout(timer); resolve({}); },
      { timeout: 3500, maximumAge: 60000 }
    );
  });
}

export const PERIOD_DAYS = 14;

// Pay periods run in fixed 14-day blocks from the anchor date in settings, so
// every admin sees the same boundaries no matter when they open the screen.
export function periodStartFor(date, anchorIso) {
  const anchor = new Date(`${anchorIso || '2026-01-05'}T00:00:00`);
  const d = new Date(date); d.setHours(0, 0, 0, 0);
  const blocks = Math.floor((d - anchor) / (PERIOD_DAYS * 86400000));
  const start = new Date(anchor);
  start.setDate(start.getDate() + blocks * PERIOD_DAYS);
  return start;
}

export function periodRange() {
  const from = new Date(state.tsPeriodStart);
  const to = new Date(state.tsPeriodStart);
  to.setDate(to.getDate() + PERIOD_DAYS);
  return { from, to };
}

// Mirrors the server's California meal-period rule: a workday over five hours
// owes one unpaid 30-minute meal period, over ten hours owes a second.
export function summariseDaysLocal(entries, breaks) {
  const first = breaks?.firstMealAfterMs ?? 5 * 3600000;
  const second = breaks?.secondMealAfterMs ?? 10 * 3600000;
  const mealMs = breaks?.mealMs ?? 1800000;
  const days = new Map();
  for (const e of entries) {
    if (!e.clock_out) continue;
    const date = dateKey(e.clock_in);
    const key = `${e.user_id}|${date}`;
    const day = days.get(key) || { user_id: e.user_id, date, workedMs: 0, entries: [] };
    day.workedMs += new Date(e.clock_out) - new Date(e.clock_in);
    day.entries.push(e);
    days.set(key, day);
  }
  for (const day of days.values()) {
    if (day.workedMs > second) day.breakMs = 2 * mealMs;
    else if (day.workedMs > first) day.breakMs = mealMs;
    else day.breakMs = 0;
    day.paidMs = Math.max(0, day.workedMs - day.breakMs);
  }
  return days;
}
