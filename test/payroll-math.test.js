const test = require('node:test');
const assert = require('node:assert/strict');
require('./helper');
const { computeStub, checkPeriod } = require('../server/lib/payroll');
const { buildAchFile } = require('../server/lib/nacha');

const H = 3600000;
const stub = (over = {}) => ({ regular_ms: 40 * H, ot15_ms: 0, ot20_ms: 0, rate_cents: 2000, lines: [], federal_cents: 0, state_cents: 0, ...over });

test('a plain 40-hour stub', () => {
  const s = computeStub(stub({ federal_cents: 5000, state_cents: 1000 }), {}, '2026-11-20');
  assert.equal(s.gross_cents, 80000);
  assert.equal(s.ss_cents, 4960);
  assert.equal(s.medicare_cents, 1160);
  assert.equal(s.sdi_cents, 1040);
  assert.equal(s.net_cents, 80000 - 5000 - 1000 - 4960 - 1160 - 1040);
});

test('overtime pays 1.5x and 2x', () => {
  assert.equal(computeStub(stub({ ot15_ms: 2 * H, ot20_ms: H }), {}, '2026-11-20').gross_cents, 80000 + 6000 + 4000);
});

test('extra lines: what is taxed and what is paid', () => {
  const line = (kind, cents) => computeStub(stub({ lines: [{ kind, cents }] }), {}, '2026-11-20');
  const plain = computeStub(stub(), {}, '2026-11-20');
  const tips = line('tips', 10000);
  assert.equal(tips.gross_cents, plain.gross_cents); // already in their pocket
  assert.equal(tips.taxable_cents, 90000);
  assert.ok(tips.net_cents < plain.net_cents); // only the tax comes out
  assert.equal(line('reimbursement', 5000).net_cents, plain.net_cents + 5000);
  assert.equal(line('reimbursement', 5000).taxable_cents, plain.taxable_cents);
  assert.equal(line('deduction', 5000).net_cents, plain.net_cents - 5000);
  assert.equal(line('bonus', 5000).gross_cents, 85000);
});

test('Social Security stops at the wage base; extra Medicare starts at $200,000', () => {
  assert.equal(computeStub(stub(), { taxable: 184_500_00 - 10000 }, '2026-11-20').ss_cents, 620);
  assert.equal(computeStub(stub(), { taxable: 184_500_00 }, '2026-11-20').ss_cents, 0);
  assert.equal(computeStub(stub(), { taxable: 199_500_00 }, '2026-11-20').medicare_cents, Math.round(80000 * 0.0145 + 30000 * 0.009));
});

test('rates follow the year of the pay date', () => {
  assert.equal(computeStub(stub(), {}, '2027-01-08').sdi_cents, 1120);
  assert.match(checkPeriod('2026-11-02', '2031-01-06'), /2031/);
});

test('periods start on a Monday and pay on a weekday', () => {
  assert.equal(checkPeriod('2026-11-02', '2026-11-20'), null);
  assert.match(checkPeriod('2026-11-03', '2026-11-20'), /Monday/);
  assert.match(checkPeriod('2026-11-02', '2026-11-21'), /weekend/);
  assert.match(checkPeriod('2026-02-31', '2026-11-20'), /Pick/);
});

test('the bank file follows the NACHA layout', () => {
  const payments = Array.from({ length: 12 }, (_, i) => ({ name: `Zoë Person ${i}`, ref: `EE-${i}`, routing: '121000248', account: `12345${i}`, kind: i ? 'checking' : 'savings', cents: 100000 + i }));
  const { file, totalCents, count } = buildAchFile({
    company: { name: 'E&E Events LLC', bankName: 'Test Bank', bankRouting: '021000021', originId: '1234567890', companyId: '1234567890' },
    payments, payDate: '2026-11-20', created: new Date('2026-11-17T20:15:00Z'),
  });
  const lines = file.trimEnd().split('\r\n');
  assert.ok(lines.every((l) => l.length === 94));
  assert.equal(lines.length % 10, 0);
  assert.deepEqual(lines.slice(0, 16).map((l) => l[0]).join(''), '1566666666666689');
  assert.equal(lines[0].slice(3, 13), ' 021000021');
  assert.equal(lines[0].slice(23, 33), '2611172015');
  assert.equal(lines[1].slice(69, 75), '261120');
  assert.equal(lines[2].slice(1, 3), '32');
  assert.equal(lines[3].slice(1, 3), '22');
  assert.equal(lines[3].slice(3, 12), '121000248');
  assert.equal(lines[3].slice(29, 39), '0000100001');
  assert.equal(lines[3].slice(54, 76), 'ZOE PERSON 1'.padEnd(22));
  assert.equal(lines[3].slice(79), '021000020000002'); // trace number
  assert.equal(lines[14].slice(4, 10), '000012');
  assert.equal(lines[14].slice(10, 20), String(12100024 * 12).padStart(10, '0'));
  assert.equal(lines[14].slice(32, 44), String(totalCents).padStart(12, '0'));
  assert.equal(lines[15].slice(7, 13), '000002'); // blocks of ten
  assert.equal(count, 12);
});
