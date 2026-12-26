const router = require('express').Router();
const { db, tx } = require('../lib/db');
const { requireAuth, requireAdmin, confirmPin } = require('../lib/auth');
const { getSettings, isRouting } = require('../lib/settings');
const { notify, adminIds } = require('../lib/notify');
const { TZ, addDays, todayLocal, localParts } = require('../lib/time');
const { encrypt, decrypt, keyInEnv } = require('../lib/vault');
const { buildAchFile } = require('../lib/nacha');
const { buildPaystubPdf } = require('../lib/paystub-pdf');
const { PERIOD_DAYS, LINE_KINDS, computeStub, ytdBefore, periodHours, checkPeriod } = require('../lib/payroll');
const events = require('../lib/events');

const isCents = (n) => Number.isInteger(n) && n >= 0 && n <= 100_000_00;

/* ------------------------------ a person's own ------------------------------- */

const ACCOUNT_FIELDS = 'holder, kind, last4, status, updated_at';

router.get('/api/me/pay', requireAuth, (req, res) => {
  const stubs = db.prepare(`
    SELECT s.id, s.gross_cents, s.net_cents, s.deposit_last4, r.period_start, r.period_end, r.pay_date
    FROM pay_stubs s JOIN pay_runs r ON r.id = s.run_id
    WHERE s.user_id = ? AND r.status = 'final' ORDER BY r.pay_date DESC, s.id DESC
  `).all(req.user.id);
  const account = db.prepare(`SELECT ${ACCOUNT_FIELDS} FROM bank_accounts WHERE user_id = ?`).get(req.user.id) || null;
  res.json({ stubs, account });
});

// The full number is never sent back out — not to its owner, not to an admin.
// Every change goes back to "pending", so a payroll can't be redirected by
// someone who only got hold of a PIN: an admin has to confirm it first.
router.put('/api/me/bank', requireAuth, (req, res) => {
  const { holder, kind, routing, account, account_again } = req.body || {};
  const r = String(routing || '').replace(/\D/g, '');
  const a = String(account || '').replace(/[\s-]/g, '');
  if (!String(holder || '').trim()) return res.status(400).json({ error: 'Enter the name on the account' });
  if (!['checking', 'savings'].includes(kind)) return res.status(400).json({ error: 'Choose checking or savings' });
  if (!isRouting(r)) return res.status(400).json({ error: 'That routing number is not valid — check the 9 digits' });
  if (!/^\d{4,17}$/.test(a)) return res.status(400).json({ error: 'An account number is 4 to 17 digits' });
  if (a !== String(account_again || '').replace(/[\s-]/g, '')) return res.status(400).json({ error: 'The two account numbers do not match' });
  if (!confirmPin(req, res)) return;

  db.prepare(`
    INSERT INTO bank_accounts (user_id, holder, kind, routing_enc, account_enc, last4) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET holder = excluded.holder, kind = excluded.kind,
      routing_enc = excluded.routing_enc, account_enc = excluded.account_enc, last4 = excluded.last4,
      status = 'pending', verified_by = NULL, updated_at = datetime('now')
  `).run(req.user.id, String(holder).trim().slice(0, 60), kind, encrypt(r), encrypt(a), a.slice(-4));

  notify([req.user.id], {
    title: 'Your direct deposit details were changed',
    body: 'If this was not you, tell the office right away.',
    url: '/#/pay', category: 'pay',
  });
  notify(adminIds(req.user.id), {
    title: `Confirm ${req.user.name}'s bank account`,
    body: 'Check with them in person or by phone before approving it for direct deposit.',
    url: '/#/payroll', category: 'admin',
  });
  events.broadcast('payroll', {});
  res.json({ account: db.prepare(`SELECT ${ACCOUNT_FIELDS} FROM bank_accounts WHERE user_id = ?`).get(req.user.id) });
});

router.delete('/api/me/bank', requireAuth, (req, res) => {
  if (!confirmPin(req, res)) return;
  db.prepare('DELETE FROM bank_accounts WHERE user_id = ?').run(req.user.id);
  events.broadcast('payroll', {});
  res.json({ ok: true });
});

/* ------------------------------- shaping runs -------------------------------- */

const shapeRun = (r) => r && { ...r, employer: JSON.parse(r.employer) };
const shapeStub = (s) => ({ ...s, lines: JSON.parse(s.lines), ytd: JSON.parse(s.ytd) });
const getRun = (id) => shapeRun(db.prepare('SELECT * FROM pay_runs WHERE id = ?').get(Number(id)));
const stubsOf = (runId) => db.prepare('SELECT * FROM pay_stubs WHERE run_id = ? ORDER BY name').all(runId).map(shapeStub);

function recompute(stub, run) {
  const c = computeStub(stub, ytdBefore(stub.user_id, run), run.pay_date);
  db.prepare(`
    UPDATE pay_stubs SET lines = ?, federal_cents = ?, state_cents = ?, ss_cents = ?, medicare_cents = ?, sdi_cents = ?,
      gross_cents = ?, taxable_cents = ?, net_cents = ?, ytd = ? WHERE id = ?
  `).run(JSON.stringify(stub.lines), stub.federal_cents, stub.state_cents, c.ss_cents, c.medicare_cents, c.sdi_cents,
    c.gross_cents, c.taxable_cents, c.net_cents, JSON.stringify(c.ytd), stub.id);
  return { ...stub, ...c };
}

// Tips the person logged during the period: taxed on this stub, not paid again.
function tipLine(userId, run) {
  const { cents } = db.prepare('SELECT COALESCE(SUM(cents), 0) AS cents FROM tip_log WHERE user_id = ? AND date >= ? AND date <= ?')
    .get(userId, run.period_start, run.period_end);
  return cents ? [{ kind: 'tips', label: LINE_KINDS.tips.label, cents, auto: true }] : [];
}

// (Re)builds a draft's stubs from the approved timesheet, keeping whatever an
// admin already typed for people who are still on it.
function fillRun(run) {
  const { error, people } = periodHours(run.period_start, run.period_end);
  if (error) return error;
  if (!people.length) return 'Nobody has approved hours in that pay period';
  const rates = new Map(db.prepare('SELECT user_id, rate_cents FROM pay_profiles').all().map((p) => [p.user_id, p.rate_cents]));
  const missing = people.filter((p) => !rates.get(p.user_id)).map((p) => p.name);
  if (missing.length) return `Set an hourly rate first for: ${missing.join(', ')}`;

  const existing = new Map(stubsOf(run.id).map((s) => [s.user_id, s]));
  const refOf = db.prepare('SELECT worker_id FROM users WHERE id = ?');
  const insert = db.prepare(`
    INSERT INTO pay_stubs (run_id, user_id, name, employee_ref, rate_cents, regular_ms, ot15_ms, ot20_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  db.prepare('DELETE FROM pay_stubs WHERE run_id = ?').run(run.id);
  for (const p of people) {
    const old = existing.get(p.user_id);
    const rate = rates.get(p.user_id);
    const ref = refOf.get(p.user_id).worker_id || `EE-${p.user_id}`;
    const { lastInsertRowid } = insert.run(run.id, p.user_id, p.name, ref, rate, p.regular_ms, p.ot15_ms, p.ot20_ms);
    // Changed hours or rate mean different withholding, so it is asked for again.
    const same = old && old.rate_cents === rate && old.regular_ms === p.regular_ms && old.ot15_ms === p.ot15_ms && old.ot20_ms === p.ot20_ms;
    recompute({
      ...p, id: Number(lastInsertRowid), rate_cents: rate,
      lines: [...(old?.lines.filter((l) => !l.auto) || []), ...tipLine(p.user_id, run)],
      federal_cents: same ? old.federal_cents : null, state_cents: same ? old.state_cents : null,
    }, run);
  }
  return null;
}

/* ----------------------------------- admin ----------------------------------- */

router.get('/api/payroll', requireAuth, requireAdmin, (req, res) => {
  const people = db.prepare(`
    SELECT u.id, u.name, u.color, COALESCE(p.rate_cents, 0) AS rate_cents,
           b.holder, b.kind, b.last4, b.status AS bank_status, b.updated_at AS bank_updated_at
    FROM users u LEFT JOIN pay_profiles p ON p.user_id = u.id LEFT JOIN bank_accounts b ON b.user_id = u.id
    ORDER BY u.name
  `).all();
  const runs = db.prepare(`
    SELECT r.id, r.period_start, r.period_end, r.pay_date, r.status, COUNT(s.id) AS people,
           COALESCE(SUM(s.gross_cents), 0) AS gross_cents, COALESCE(SUM(s.net_cents), 0) AS net_cents
    FROM pay_runs r LEFT JOIN pay_stubs s ON s.run_id = r.id GROUP BY r.id ORDER BY r.pay_date DESC, r.id DESC
  `).all();
  res.json({ people, runs, key_in_env: keyInEnv, time_zone: TZ, time_zone_set: !!process.env.APP_TZ });
});

router.put('/api/payroll/people/:id/rate', requireAuth, requireAdmin, (req, res) => {
  const cents = req.body?.rate_cents;
  if (!Number.isInteger(cents) || cents < 0 || cents > 1000_00) return res.status(400).json({ error: 'Enter an hourly rate' });
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(Number(req.params.id))) return res.status(404).json({ error: 'User not found' });
  db.prepare(`
    INSERT INTO pay_profiles (user_id, rate_cents) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET rate_cents = excluded.rate_cents, updated_at = datetime('now')
  `).run(Number(req.params.id), cents);
  res.json({ ok: true });
});

// `last4` pins the approval to the account the admin was looking at, in case
// it was changed again while they were on the phone.
router.post('/api/payroll/people/:id/verify-bank', requireAuth, requireAdmin, (req, res) => {
  const { changes } = db.prepare(`
    UPDATE bank_accounts SET status = 'verified', verified_by = ? WHERE user_id = ? AND last4 = ? AND updated_at = ?
  `).run(req.user.id, Number(req.params.id), String(req.body?.last4 || ''), String(req.body?.updated_at || ''));
  if (!changes) return res.status(409).json({ error: 'That account was just changed — look at it again' });
  notify([Number(req.params.id)], { title: 'Direct deposit is on', body: 'Your bank account was confirmed.', url: '/#/pay', category: 'pay' });
  events.broadcast('payroll', {});
  res.json({ ok: true });
});

router.post('/api/payroll/runs', requireAuth, requireAdmin, (req, res) => {
  const { period_start: start, pay_date: payDate } = req.body || {};
  const problem = checkPeriod(start, payDate);
  if (problem) return res.status(400).json({ error: problem });
  const end = addDays(start, PERIOD_DAYS - 1);
  if (end >= todayLocal()) return res.status(400).json({ error: 'That pay period is not over yet' });
  if (db.prepare(`SELECT 1 FROM pay_runs WHERE status != 'void' AND period_start <= ? AND period_end >= ?`).get(end, start)) {
    return res.status(409).json({ error: 'There is already a payroll for that period' });
  }
  let id;
  let error;
  try {
    tx(() => {
      id = Number(db.prepare('INSERT INTO pay_runs (period_start, period_end, pay_date, created_by) VALUES (?, ?, ?, ?)')
        .run(start, end, payDate, req.user.id).lastInsertRowid);
      error = fillRun(getRun(id));
      if (error) throw new Error('rollback');
    });
  } catch (err) {
    if (error) return res.status(400).json({ error });
    throw err;
  }
  events.broadcast('payroll', {});
  res.json({ id });
});

function draftOnly(req, res, run) {
  if (!run) res.status(404).json({ error: 'Payroll not found' });
  else if (run.status !== 'draft') res.status(400).json({ error: 'That payroll is already issued' });
  else return true;
  return false;
}

router.get('/api/payroll/runs/:id', requireAuth, requireAdmin, (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Payroll not found' });
  const verified = new Map(db.prepare(`SELECT user_id, last4 FROM bank_accounts WHERE status = 'verified'`).all().map((b) => [b.user_id, b.last4]));
  res.json({
    run,
    stubs: stubsOf(run.id).map((s) => ({ ...s, bank_last4: verified.get(s.user_id) || null })),
    exports: db.prepare('SELECT entries, total_cents, created_at FROM ach_exports WHERE run_id = ? ORDER BY id').all(run.id),
    line_kinds: LINE_KINDS,
  });
});

router.post('/api/payroll/runs/:id/recalculate', requireAuth, requireAdmin, (req, res) => {
  const run = getRun(req.params.id);
  if (!draftOnly(req, res, run)) return;
  // Checked before anything is rewritten, so a refusal leaves the draft alone.
  const error = tx(() => fillRun(run));
  if (error) return res.status(400).json({ error });
  res.json({ ok: true });
});

router.delete('/api/payroll/runs/:id', requireAuth, requireAdmin, (req, res) => {
  const run = getRun(req.params.id);
  if (!draftOnly(req, res, run)) return;
  db.prepare('DELETE FROM pay_runs WHERE id = ?').run(run.id);
  events.broadcast('payroll', {});
  res.json({ ok: true });
});

router.patch('/api/payroll/stubs/:id', requireAuth, requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM pay_stubs WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Paystub not found' });
  const run = getRun(row.run_id);
  if (!draftOnly(req, res, run)) return;
  const stub = shapeStub(row);
  const { federal_cents, state_cents, lines } = req.body || {};
  for (const [key, value] of [['federal_cents', federal_cents], ['state_cents', state_cents]]) {
    if (value === undefined) continue;
    if (value !== null && !isCents(value)) return res.status(400).json({ error: 'Withholding must be zero or more' });
    stub[key] = value;
  }
  if (lines !== undefined) {
    if (!Array.isArray(lines) || lines.length > 12) return res.status(400).json({ error: 'That is too many extra lines' });
    const clean = [];
    for (const l of lines) {
      if (!Object.hasOwn(LINE_KINDS, l?.kind) || !isCents(l.cents) || !l.cents) return res.status(400).json({ error: 'Every extra line needs an amount' });
      clean.push({ kind: l.kind, label: String(l.label || '').trim().slice(0, 50) || LINE_KINDS[l.kind].label, cents: l.cents, ...(l.auto && { auto: true }) });
    }
    stub.lines = clean;
  }
  // The editor shows the result while someone is still typing; that saves nothing.
  if (req.body.preview) return res.json({ stub: { ...stub, ...computeStub(stub, ytdBefore(stub.user_id, run), run.pay_date) } });
  res.json({ stub: recompute(stub, run) });
});

router.post('/api/payroll/runs/:id/finalize', requireAuth, requireAdmin, (req, res) => {
  const run = getRun(req.params.id);
  if (!draftOnly(req, res, run)) return;
  const stop = (error, code = 400) => res.status(code).json({ error });

  const settings = getSettings();
  if (!settings.employer_name || !settings.employer_address) return stop("Add the company's legal name and address first — California requires both on a paystub");
  if (db.prepare(`SELECT 1 FROM pay_runs WHERE status = 'final' AND pay_date > ?`).get(run.pay_date)) {
    return stop('A later payroll was already issued. Year-to-date totals only add up when payrolls are issued in order.');
  }
  const stubs = stubsOf(run.id);
  const blank = stubs.filter((s) => s.federal_cents === null || s.state_cents === null).map((s) => s.name);
  if (blank.length) return stop(`Enter federal and California withholding (0 is fine if it is really zero) for: ${blank.join(', ')}`);

  // The punches may have been edited since the draft was made.
  const { error, people } = periodHours(run.period_start, run.period_end);
  if (error) return stop(error);
  const key = (p) => [p.user_id, p.regular_ms, p.ot15_ms, p.ot20_ms].join(':');
  if (people.map(key).sort().join() !== stubs.map(key).sort().join()) return stop('The timesheet changed after this draft was made — tap Recalculate, then review again', 409);

  const done = tx(() => {
    const fresh = stubs.map((s) => recompute(s, run));
    const short = fresh.filter((s) => s.net_cents < 0).map((s) => s.name);
    if (short.length) return { short };
    db.prepare(`UPDATE pay_runs SET status = 'final', employer = ?, finalized_at = datetime('now') WHERE id = ?`)
      .run(JSON.stringify({ name: settings.employer_name, address: settings.employer_address }), run.id);
    return {};
  });
  if (done.short) return stop(`Deductions are more than the pay for: ${done.short.join(', ')}`);
  notify(stubs.map((s) => s.user_id).filter(Boolean), {
    title: 'Your paystub is ready', body: `Pay date ${run.pay_date}`, url: '/#/pay', category: 'pay',
  });
  events.broadcast('payroll', {});
  res.json({ ok: true });
});

// Undoes the most recent payroll. The stubs stay on file, marked VOID.
router.post('/api/payroll/runs/:id/void', requireAuth, requireAdmin, (req, res) => {
  const run = getRun(req.params.id);
  if (run?.status !== 'final') return res.status(400).json({ error: 'Only an issued payroll can be voided' });
  if (!confirmPin(req, res)) return;
  const latest = db.prepare(`SELECT id FROM pay_runs WHERE status = 'final' ORDER BY pay_date DESC, id DESC LIMIT 1`).get();
  if (latest.id !== run.id) return res.status(400).json({ error: 'Void the later payrolls first, so year-to-date totals stay right' });
  db.prepare(`UPDATE pay_runs SET status = 'void' WHERE id = ?`).run(run.id);
  notify(stubsOf(run.id).map((s) => s.user_id).filter(Boolean), {
    title: 'A paystub was withdrawn', body: `The paystub for ${run.pay_date} was voided. A corrected one will follow.`, url: '/#/pay', category: 'pay',
  });
  events.broadcast('payroll', {});
  res.json({ ok: true });
});

// The direct deposit file, to upload at the company's bank. The app moves no
// money itself. Asks for the admin's PIN because it holds full account numbers,
// and says so before producing a second copy — uploading twice pays twice.
router.post('/api/payroll/runs/:id/ach', requireAuth, requireAdmin, (req, res) => {
  const run = getRun(req.params.id);
  if (run?.status !== 'final') return res.status(400).json({ error: 'Issue the payroll first' });
  const s = getSettings();
  if (!s.ach_bank_name || !s.ach_bank_routing || !s.ach_origin_id || !s.ach_company_id) {
    return res.status(400).json({ error: "Fill in your bank's direct deposit details first" });
  }
  const today = todayLocal();
  if (run.pay_date < today) return res.status(400).json({ error: 'The pay date has already passed, so a bank would reject this file' });
  if (!confirmPin(req, res)) return;
  const earlier = db.prepare('SELECT created_at FROM ach_exports WHERE run_id = ? ORDER BY id').all(run.id);
  if (earlier.length && !req.body?.again) {
    return res.status(409).json({ already: true, error: 'This file was already downloaded. Uploading it twice pays everyone twice.' });
  }

  // A second copy pays exactly who the first did: someone verified since then
  // may already hold a check for this payroll.
  const accounts = db.prepare(`
    SELECT s.id AS stub_id, s.name, s.employee_ref AS ref, s.net_cents AS cents, b.last4, b.kind, b.routing_enc, b.account_enc
    FROM pay_stubs s JOIN bank_accounts b ON b.user_id = s.user_id
    WHERE s.run_id = ? AND s.net_cents > 0 AND b.status = 'verified' AND (? = 0 OR s.deposit_last4 IS NOT NULL) ORDER BY s.name
  `).all(run.id, earlier.length);
  if (!accounts.length) return res.status(400).json({ error: 'Nobody on this payroll has a confirmed bank account' });

  let out;
  try {
    out = buildAchFile({
      company: { name: run.employer.name, bankName: s.ach_bank_name, bankRouting: s.ach_bank_routing, originId: s.ach_origin_id, companyId: s.ach_company_id },
      payments: accounts.map((a) => ({ ...a, routing: decrypt(a.routing_enc), account: decrypt(a.account_enc) })),
      payDate: run.pay_date,
      modifier: String.fromCharCode(65 + (db.prepare('SELECT created_at FROM ach_exports ORDER BY id DESC LIMIT 200').all()
        .filter((e) => localParts(`${e.created_at.replace(' ', 'T')}Z`).date === today).length % 26)),
    });
  } catch (err) { return res.status(400).json({ error: err.message }); }

  tx(() => {
    const mark = db.prepare('UPDATE pay_stubs SET deposit_last4 = ? WHERE id = ?');
    for (const a of accounts) mark.run(a.last4, a.stub_id);
    db.prepare('INSERT INTO ach_exports (run_id, user_id, entries, total_cents) VALUES (?, ?, ?, ?)').run(run.id, req.user.id, out.count, out.totalCents);
  });
  res.set({
    'Content-Type': 'text/plain', 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="direct-deposit-${run.pay_date}.ach"`,
  });
  res.send(out.file);
});

// One paystub. People can open their own once it is issued; admins any.
router.get('/api/paystubs/:id/pdf', requireAuth, async (req, res) => {
  const row = db.prepare('SELECT * FROM pay_stubs WHERE id = ?').get(Number(req.params.id));
  const run = row && getRun(row.run_id);
  const own = row?.user_id === req.user.id && run.status === 'final';
  if (!row || (!own && req.user.role !== 'admin')) return res.status(404).json({ error: 'Paystub not found' });
  if (run.status === 'draft') {
    const s = getSettings();
    run.employer = { name: s.employer_name || 'Company name not set', address: s.employer_address };
  }
  res.set({
    'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store',
    'Content-Disposition': `inline; filename="paystub-${run.pay_date}.pdf"`,
  });
  res.send(await buildPaystubPdf(shapeStub(row), run));
});

module.exports = router;
