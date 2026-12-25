const { db } = require('./db');
const { localParts, addDays, weekStart, HOUR_MS, TIME_ENTRY_QUERY, summariseDays, caOvertime } = require('./time');

const PERIOD_DAYS = 14;

/* Employee-side payroll taxes that are a flat percentage, by the year of the
   pay date. Income tax withholding (federal and state) is NOT here: it depends
   on each person's W-4 / DE 4 and the year's tables, so an admin enters it. A
   year with no row can't be run — a wrong rate is worse than a stop sign.
   Sources: SSA contribution and benefit base; California EDD SDI rate. */
const TAX_YEARS = {
  2026: { ssWageBase: 184_500_00, sdiRate: 0.013 },
  2027: { ssWageBase: 192_300_00, sdiRate: 0.014 },
};
const SS_RATE = 0.062;
const MEDICARE_RATE = 0.0145;
const EXTRA_MEDICARE_RATE = 0.009;
const EXTRA_MEDICARE_OVER = 200_000_00;

/* The extra lines a stub can carry on top of hours.
     taxed: counts toward taxable wages    paid: is money in this paycheck */
const LINE_KINDS = {
  bonus: { label: 'Bonus', taxed: true, paid: true },
  premium: { label: 'Missed meal / rest premium', taxed: true, paid: true },
  tips: { label: 'Tips already received', taxed: true, paid: false },
  reimbursement: { label: 'Reimbursement', taxed: false, paid: true },
  deduction: { label: 'Deduction', deduct: true },
};

const pay = (ms, rateCents, multiple = 1) => Math.round((ms * rateCents * multiple) / HOUR_MS);

// Everything on a stub that can be worked out from its inputs. `ytd` is what
// the person was already paid this calendar year, before this stub.
function computeStub(stub, ytd, payDate) {
  const year = TAX_YEARS[payDate.slice(0, 4)];
  const sum = (test) => stub.lines.filter((l) => test(LINE_KINDS[l.kind])).reduce((n, l) => n + l.cents, 0);

  const hourly = pay(stub.regular_ms, stub.rate_cents) + pay(stub.ot15_ms, stub.rate_cents, 1.5) + pay(stub.ot20_ms, stub.rate_cents, 2);
  const gross = hourly + sum((k) => k.taxed && k.paid);
  const taxable = gross + sum((k) => k.taxed && !k.paid);
  const before = ytd.taxable || 0;

  const ss = Math.round(Math.max(0, Math.min(taxable, year.ssWageBase - before)) * SS_RATE);
  const extra = Math.max(0, before + taxable - EXTRA_MEDICARE_OVER) - Math.max(0, before - EXTRA_MEDICARE_OVER);
  const medicare = Math.round(taxable * MEDICARE_RATE + extra * EXTRA_MEDICARE_RATE);
  const sdi = Math.round(taxable * year.sdiRate);
  const withheld = (stub.federal_cents || 0) + (stub.state_cents || 0) + ss + medicare + sdi;
  const deductions = sum((k) => k.deduct);
  const reimbursed = sum((k) => k.paid && !k.taxed);
  const net = gross - withheld - deductions + reimbursed;

  const add = (key, value) => (ytd[key] || 0) + value;
  return {
    ss_cents: ss, medicare_cents: medicare, sdi_cents: sdi,
    gross_cents: gross, taxable_cents: taxable, net_cents: net,
    ytd: {
      gross: add('gross', gross), taxable: add('taxable', taxable),
      federal: add('federal', stub.federal_cents || 0), state: add('state', stub.state_cents || 0),
      ss: add('ss', ss), medicare: add('medicare', medicare), sdi: add('sdi', sdi),
      deductions: add('deductions', deductions), net: add('net', net),
    },
  };
}

// What this person was paid earlier in the pay date's calendar year.
async function ytdBefore(userId, run) {
  const row = await db.get(`
    SELECT s.ytd FROM pay_stubs s JOIN pay_runs r ON r.id = s.run_id
    WHERE s.user_id = ? AND r.status = 'final' AND r.id != ?
      AND substr(r.pay_date, 1, 4) = ? AND r.pay_date <= ?
    ORDER BY r.pay_date DESC, r.id DESC LIMIT 1
  `, userId, run.id || 0, run.pay_date.slice(0, 4), run.pay_date);
  return row ? JSON.parse(row.ytd) : {};
}

// Hours worked in a period of whole workweeks, split the way California pays
// them. Refuses while any punch is still running or waiting for approval.
async function periodHours(start, end) {
  // SQL narrows by UTC; the exact local-day test happens here.
  const rows = (await db.all(`${TIME_ENTRY_QUERY} WHERE t.clock_in >= ? AND t.clock_in < ?`, `${addDays(start, -1)}T00:00:00.000Z`, `${addDays(end, 2)}T00:00:00.000Z`))
    .filter((e) => { const { date } = localParts(e.clock_in); return date >= start && date <= end; });

  const open = rows.filter((e) => !e.clock_out).length;
  const pending = rows.filter((e) => e.clock_out && !e.approved).length;
  // Hours somebody sent in that nobody has answered would silently go unpaid.
  const asked = (await db.all(`SELECT starts_at FROM hour_requests WHERE status = 'pending'`))
    .filter((r) => { const { date } = localParts(r.starts_at); return date >= start && date <= end; }).length;
  if (open || pending || asked) {
    return {
      error: `Finish the timesheet first: ${[
        open && `${open} still running`, pending && `${pending} not approved`,
        asked && `${asked} hours request${asked > 1 ? 's' : ''} waiting for an answer`,
      ].filter(Boolean).join(', ')}.`,
    };
  }
  const people = [...Map.groupBy(summariseDays(rows).values(), (d) => d.user_id)].map(([user_id, days]) => {
    const ot = caOvertime(days);
    return { user_id, name: days[0].user_name, regular_ms: ot.regularMs, ot15_ms: ot.ot15Ms, ot20_ms: ot.ot20Ms };
  });
  return { people };
}

// Weekly overtime can only be figured on whole weeks, so a period is always
// two full Monday-to-Sunday weeks.
function checkPeriod(start, payDate) {
  const real = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d)) && addDays(d, 0) === d;
  if (!real(start) || !real(payDate)) return 'Pick a pay period and a pay date';
  if (weekStart(start) !== start) return 'The pay period has to start on a Monday — change it in Timesheets → Pay period settings';
  if (payDate < start) return 'The pay date is before the period starts';
  if ([0, 6].includes(new Date(`${payDate}T00:00:00Z`).getUTCDay())) return 'Banks do not settle on weekends — pick a weekday pay date';
  if (!TAX_YEARS[payDate.slice(0, 4)]) return `Tax rates for ${payDate.slice(0, 4)} have not been added to the app yet`;
  return null;
}

module.exports = {
  PERIOD_DAYS, TAX_YEARS, LINE_KINDS, SS_RATE, MEDICARE_RATE, pay,
  computeStub, ytdBefore, periodHours, checkPeriod,
};
