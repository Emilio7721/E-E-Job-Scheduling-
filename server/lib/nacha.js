/* The file a bank takes to pay a payroll by direct deposit: a NACHA "PPD
   credit" batch. Fixed-width, 94 characters a line, blocked in tens. */

const text = (v, n) => String(v ?? '').normalize('NFD').replace(/[^\x20-\x7e]/g, '').toUpperCase().slice(0, n).padEnd(n);
const num = (v, n) => {
  const s = String(v);
  if (s.length > n) throw new Error('A payment is too large for the bank file');
  return s.padStart(n, '0');
};
const right = (v, n) => String(v).slice(0, n).padStart(n);

/**
 * company:  { name, bankName, bankRouting, originId, companyId }
 * payments: [{ name, ref, routing, account, kind, cents }]
 * payDate:  'YYYY-MM-DD'      created: Date      modifier: 'A'..'Z'
 */
function buildAchFile({ company, payments, payDate, created = new Date(), modifier = 'A' }) {
  if (!payments.length) throw new Error('There is nobody to pay by direct deposit');
  const odfi = company.bankRouting.slice(0, 8);
  const stamp = created.toISOString();
  const today = stamp.slice(2, 10).replace(/-/g, '');
  const effective = payDate.slice(2).replace(/-/g, '');

  const lines = [
    '1' + '01' + right(company.bankRouting, 10) + right(company.originId, 10) + today
      + stamp.slice(11, 16).replace(':', '') + modifier + '094' + '10' + '1'
      + text(company.bankName, 23) + text(company.name, 23) + text('', 8),
    '5' + '220' + text(company.name, 16) + text('', 20) + text(company.companyId, 10) + 'PPD'
      + text('PAYROLL', 10) + today + effective + '   ' + '1' + odfi + num(1, 7),
  ];

  let hash = 0;
  let total = 0;
  payments.forEach((p, i) => {
    if (!Number.isInteger(p.cents) || p.cents <= 0) throw new Error('Every deposit must be a positive amount');
    hash += Number(p.routing.slice(0, 8));
    total += p.cents;
    lines.push('6' + (p.kind === 'savings' ? '32' : '22') + p.routing + text(p.account, 17) + num(p.cents, 10)
      + text(p.ref, 15) + text(p.name, 22) + '  ' + '0' + odfi + num(i + 1, 7));
  });
  const entryHash = String(hash % 1e10).padStart(10, '0');

  lines.push('8' + '220' + num(payments.length, 6) + entryHash + num(0, 12) + num(total, 12)
    + text(company.companyId, 10) + text('', 19) + text('', 6) + odfi + num(1, 7));
  const blocks = Math.ceil((lines.length + 1) / 10);
  lines.push('9' + num(1, 6) + num(blocks, 6) + num(payments.length, 8) + entryHash + num(0, 12) + num(total, 12) + text('', 39));
  while (lines.length < blocks * 10) lines.push('9'.repeat(94));

  if (lines.some((l) => l.length !== 94)) throw new Error('The bank file came out malformed');
  return { file: lines.join('\r\n') + '\r\n', totalCents: total, count: payments.length };
}

module.exports = { buildAchFile };
