const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { pdfSafe } = require('./checklist-pdf');
const { HOUR_MS } = require('./time');
const { LINE_KINDS, pay } = require('./payroll');

const money = (cents) => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hours = (ms) => (ms / HOUR_MS).toFixed(2);
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

/* The itemized wage statement, carrying what California Labor Code §226(a)
   asks for: gross, total hours, deductions, net, period dates, the person's
   name and employee ID, the employer's legal name and address, and every
   hourly rate with the hours worked at it. */
async function buildPaystubPdf(stub, run) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([612, 792]);
  const [L, R] = [54, 558];
  const grey = rgb(0.4, 0.4, 0.4);
  let y = 738;

  const put = (text, x, { f = font, size = 10, color = rgb(0, 0, 0), right = false } = {}) => {
    const s = pdfSafe(text);
    page.drawText(s, { x: right ? x - f.widthOfTextAtSize(s, size) : x, y, size, font: f, color });
  };
  const rule = () => { page.drawLine({ start: { x: L, y: y + 6 }, end: { x: R, y: y + 6 }, thickness: 0.7, color: rgb(0.8, 0.8, 0.8) }); y -= 10; };
  const head = (title, cols) => {
    y -= 12;
    put(title, L, { f: bold, size: 11 });
    for (const [text, x] of cols) put(text, x, { size: 8, color: grey, right: true });
    y -= 10; rule();
  };
  const row = (label, cells, f = font) => {
    put(label, L, { f });
    for (const [text, x] of cells) put(text, x, { f, right: true });
    y -= 16;
  };

  const { employer } = run;
  put(employer.name, L, { f: bold, size: 15 });
  put('EARNINGS STATEMENT', R, { f: bold, size: 11, right: true });
  y -= 15;
  put(employer.address, L, { size: 9, color: grey });
  if (run.status !== 'final') put(run.status === 'void' ? 'VOID' : 'DRAFT - NOT ISSUED', R, { f: bold, color: rgb(0.8, 0.1, 0.1), right: true });
  y -= 24; rule();
  y -= 4;
  row(stub.name, [[`Pay period  ${day(run.period_start)} - ${day(run.period_end)}`, R]], bold);
  row(`Employee ID  ${stub.employee_ref}`, [[`Pay date  ${day(run.pay_date)}`, R]]);

  const ytd = stub.ytd;
  const [C1, C2, C3] = [330, 410, 490];
  head('Earnings', [['RATE', C1], ['HOURS', C2], ['THIS PERIOD', C3], ['YEAR TO DATE', R]]);
  for (const [label, ms, multiple] of [['Regular', stub.regular_ms, 1], ['Overtime x1.5', stub.ot15_ms, 1.5], ['Double time x2', stub.ot20_ms, 2]]) {
    if (ms || multiple === 1) row(label, [[money(Math.round(stub.rate_cents * multiple)), C1], [hours(ms), C2], [money(pay(ms, stub.rate_cents, multiple)), C3]]);
  }
  const lines = (test) => stub.lines.filter((l) => test(LINE_KINDS[l.kind]));
  for (const l of lines((k) => k.taxed && k.paid)) row(l.label, [[money(l.cents), C3]]);
  row('Gross wages', [[hours(stub.regular_ms + stub.ot15_ms + stub.ot20_ms), C2], [money(stub.gross_cents), C3], [money(ytd.gross), R]], bold);
  for (const l of lines((k) => k.taxed && !k.paid)) row(`${l.label} (taxed here, not paid again)`, [[money(l.cents), C3]]);

  head('Taxes and deductions', [['THIS PERIOD', C3], ['YEAR TO DATE', R]]);
  for (const [label, cents, key] of [
    ['Federal income tax', stub.federal_cents || 0, 'federal'], ['California income tax', stub.state_cents || 0, 'state'],
    ['Social Security', stub.ss_cents, 'ss'], ['Medicare', stub.medicare_cents, 'medicare'], ['California SDI', stub.sdi_cents, 'sdi'],
  ]) row(label, [[money(cents), C3], [money(ytd[key]), R]]);
  const taken = lines((k) => k.deduct);
  for (const l of taken) row(l.label, [[money(l.cents), C3]]);
  const total = (stub.federal_cents || 0) + (stub.state_cents || 0) + stub.ss_cents + stub.medicare_cents + stub.sdi_cents
    + taken.reduce((n, l) => n + l.cents, 0);
  row('Total taxes and deductions', [[money(total), C3],
    [money(ytd.federal + ytd.state + ytd.ss + ytd.medicare + ytd.sdi + ytd.deductions), R]], bold);

  const back = lines((k) => k.paid && !k.taxed);
  if (back.length) {
    head('Reimbursements (not wages)', [['THIS PERIOD', C3]]);
    for (const l of back) row(l.label, [[money(l.cents), C3]]);
  }

  y -= 8; rule(); y -= 6;
  put('Net pay', L, { f: bold, size: 13 });
  put(money(stub.net_cents), C3, { f: bold, size: 13, right: true });
  put(money(ytd.net), R, { right: true });
  y -= 18;
  put(stub.deposit_last4 ? `Direct deposit to account ending ${stub.deposit_last4}` : 'Paid by check or other method', L, { size: 9, color: grey });

  pdf.setTitle(`Paystub ${run.pay_date}`);
  return Buffer.from(await pdf.save());
}

module.exports = { buildPaystubPdf };
