const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { start, setNow, DATA_DIR } = require('./helper');

const bank = { holder: 'Bo Worker', kind: 'checking', routing: '121000248', account: '000123456789', account_again: '000123456789' };

test('a payroll from timesheet to bank file', async (t) => {
  const { db, join } = await start('2026-11-17T20:00:00Z');
  const boss = await join('Ana Boss');
  const bo = await join('Bo Worker');
  const cy = await join('Cy Other');

  const work = async (who, startsAt, hours) => {
    const ends = new Date(Date.parse(startsAt) + hours * 3600000).toISOString();
    await who('POST', '/api/hour-requests', { starts_at: startsAt, ends_at: ends, note: '' });
    const { id } = db.prepare('SELECT MAX(id) AS id FROM hour_requests').get();
    assert.equal((await boss('POST', `/api/hour-requests/${id}/decide`, { status: 'approved' })).status, 200);
  };
  await work(bo, '2026-11-03T17:00:00.000Z', 4);
  await work(bo, '2026-11-10T17:00:00.000Z', 4);
  await work(cy, '2026-11-04T17:00:00.000Z', 4);
  const period = { period_start: '2026-11-02', pay_date: '2026-11-20' };
  let runId;

  await t.test('members are kept out of everything', async () => {
    assert.equal((await bo('GET', '/api/payroll')).status, 403);
    assert.equal((await bo('POST', '/api/payroll/runs', period)).status, 403);
    assert.equal((await bo('PUT', `/api/payroll/people/${bo.id}/rate`, { rate_cents: 99999 })).status, 403);
  });

  await t.test('needs rates and an approved timesheet first', async () => {
    assert.match((await boss('POST', '/api/payroll/runs', period)).body.error, /hourly rate/);
    for (const p of [bo, cy]) await boss('PUT', `/api/payroll/people/${p.id}/rate`, { rate_cents: 2500 });
    db.prepare('UPDATE time_entries SET approved = 0 WHERE user_id = ?').run(cy.id);
    assert.match((await boss('POST', '/api/payroll/runs', period)).body.error, /1 not approved/);
    await cy('POST', '/api/hour-requests', { starts_at: '2026-11-05T17:00:00.000Z', ends_at: '2026-11-05T19:00:00.000Z' });
    assert.match((await boss('POST', '/api/payroll/runs', period)).body.error, /1 hours request waiting/);
    db.prepare(`DELETE FROM hour_requests WHERE status = 'pending'`).run();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pay_runs').get().n, 0);
    db.prepare('UPDATE time_entries SET approved = 1').run();
    const made = await boss('POST', '/api/payroll/runs', period);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    runId = made.body.id;
    assert.equal((await boss('POST', '/api/payroll/runs', period)).status, 409);
  });

  await t.test('bank details are encrypted and wait for an admin', async () => {
    assert.equal((await bo('PUT', '/api/me/bank', { ...bank, pin: '1' })).status, 403);
    assert.match((await bo('PUT', '/api/me/bank', { ...bank, routing: '121000249', pin: bo.pin })).body.error, /routing/);
    const saved = await bo('PUT', '/api/me/bank', { ...bank, pin: bo.pin });
    assert.equal(saved.body.account.status, 'pending');
    assert.equal(saved.body.account.last4, '6789');
    assert.doesNotMatch(JSON.stringify([saved.body, (await boss('GET', '/api/payroll')).body]), /123456789|121000248/);
    const files = fs.readdirSync(DATA_DIR).filter((f) => f.startsWith('app.db'));
    for (const f of files) assert.equal(fs.readFileSync(path.join(DATA_DIR, f)).includes('000123456789'), false, f);
  });

  await t.test('cannot be issued with blanks', async () => {
    assert.match((await boss('POST', `/api/payroll/runs/${runId}/finalize`)).body.error, /legal name/);
    await boss('PUT', '/api/settings', { employer_name: 'E&E Events LLC', employer_address: '1 Main St, Modesto CA' });
    assert.match((await boss('POST', `/api/payroll/runs/${runId}/finalize`)).body.error, /withholding/);
    const { stubs } = (await boss('GET', `/api/payroll/runs/${runId}`)).body;
    assert.equal(stubs.length, 2);
    for (const s of stubs) assert.equal((await boss('PATCH', `/api/payroll/stubs/${s.id}`, { federal_cents: 1000, state_cents: 200 })).status, 200);
    assert.equal((await bo('GET', `/api/paystubs/${stubs[0].id}/pdf`)).status, 404); // still a draft
  });

  await t.test('a timesheet edit after the draft forces a review', async () => {
    db.prepare(`UPDATE time_entries SET clock_out = '2026-11-04T22:00:00.000Z' WHERE user_id = ?`).run(cy.id);
    assert.equal((await boss('POST', `/api/payroll/runs/${runId}/finalize`)).status, 409);
    await boss('POST', `/api/payroll/runs/${runId}/recalculate`);
    const { stubs } = (await boss('GET', `/api/payroll/runs/${runId}`)).body;
    const [b, c] = [bo, cy].map((p) => stubs.find((s) => s.user_id === p.id));
    assert.equal(b.federal_cents, 1000); // unchanged person keeps what was typed
    assert.equal(c.federal_cents, null);
    await boss('PATCH', `/api/payroll/stubs/${c.id}`, { federal_cents: 0, state_cents: 0 });
    assert.equal((await boss('POST', `/api/payroll/runs/${runId}/finalize`)).status, 200);
    assert.equal((await boss('PATCH', `/api/payroll/stubs/${c.id}`, { federal_cents: 5 })).status, 400);
  });

  await t.test('people see their own paystub and nobody else\'s', async () => {
    const { stubs } = (await bo('GET', '/api/me/pay')).body;
    assert.equal(stubs.length, 1);
    const pdf = await bo('GET', `/api/paystubs/${stubs[0].id}/pdf`);
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await cy('GET', `/api/paystubs/${stubs[0].id}/pdf`)).status, 404);
  });

  await t.test('the bank file: only confirmed accounts, and a warning the second time', async () => {
    const url = `/api/payroll/runs/${runId}/ach`;
    assert.match((await boss('POST', url, { pin: boss.pin })).body.error, /bank's direct deposit/);
    const set = await boss('PUT', '/api/settings', { ach_bank_name: 'Test Bank', ach_bank_routing: '021000021', ach_origin_id: '1234567890', ach_company_id: '1234567890' });
    assert.equal(set.status, 200);
    assert.match((await boss('POST', url, { pin: boss.pin })).body.error, /confirmed bank account/);
    const person = (await boss('GET', '/api/payroll')).body.people.find((p) => p.id === bo.id);
    assert.equal((await boss('POST', `/api/payroll/people/${bo.id}/verify-bank`, { last4: '0000', updated_at: person.bank_updated_at })).status, 409);
    assert.equal((await boss('POST', `/api/payroll/people/${bo.id}/verify-bank`, { last4: '6789', updated_at: person.bank_updated_at })).status, 200);
    assert.equal((await boss('POST', url, { pin: 'nope' })).status, 403);
    const file = await boss('POST', url, { pin: boss.pin });
    assert.equal(file.status, 200);
    const entries = file.body.split('\r\n').filter((l) => l[0] === '6');
    assert.equal(entries.length, 1);
    assert.match(entries[0], /^622121000248000123456789 {5}/);
    const net = db.prepare('SELECT net_cents FROM pay_stubs WHERE user_id = ?').get(bo.id).net_cents;
    assert.equal(Number(entries[0].slice(29, 39)), net);
    assert.equal((await boss('POST', url, { pin: boss.pin })).body.already, true);
    // Confirmed after the first file went out, so not on a second copy.
    await cy('PUT', '/api/me/bank', { ...bank, holder: 'Cy', pin: cy.pin });
    db.prepare(`UPDATE bank_accounts SET status = 'verified'`).run();
    const again = await boss('POST', url, { pin: boss.pin, again: true });
    assert.equal(again.body.split('\r\n').filter((l) => l[0] === '6').length, 1);
  });

  await t.test('changing the account sends it back for confirmation', async () => {
    await bo('PUT', '/api/me/bank', { ...bank, account: '55554444', account_again: '55554444', pin: bo.pin });
    assert.equal(db.prepare('SELECT status FROM bank_accounts WHERE user_id = ?').get(bo.id).status, 'pending');
  });

  await t.test('year-to-date carries forward, and only the latest run can be voided', async () => {
    setNow('2026-12-01T20:00:00Z');
    await work(bo, '2026-11-17T17:00:00.000Z', 4);
    const { body } = await boss('POST', '/api/payroll/runs', { period_start: '2026-11-16', pay_date: '2026-12-04' });
    const [s] = (await boss('GET', `/api/payroll/runs/${body.id}`)).body.stubs;
    await boss('PATCH', `/api/payroll/stubs/${s.id}`, { federal_cents: 0, state_cents: 0 });
    assert.equal((await boss('POST', `/api/payroll/runs/${body.id}/finalize`)).status, 200);
    const done = (await boss('GET', `/api/payroll/runs/${body.id}`)).body.stubs[0];
    assert.equal(done.gross_cents, 10000);
    assert.equal(done.ytd.gross, 30000);
    assert.equal(done.ytd.federal, 1000);
    assert.match((await boss('POST', `/api/payroll/runs/${runId}/void`, { pin: boss.pin })).body.error, /later payrolls/);
    assert.equal((await boss('POST', `/api/payroll/runs/${body.id}/void`, { pin: boss.pin })).status, 200);
    assert.equal((await boss('POST', `/api/payroll/runs/${runId}/void`, { pin: boss.pin })).status, 200);
    assert.equal((await bo('GET', '/api/me/pay')).body.stubs.length, 0);
  });
});
