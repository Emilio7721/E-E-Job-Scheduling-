import { shell } from '../core/shell.js';
import { render } from '../core/router.js';
import { openFile, saveFile } from '../core/files.js';
import { openModal, closeModal, toast } from '../core/ui.js';
import { openPinPad } from '../core/pinpad.js';
import { periodStartFor, PERIOD_DAYS } from '../core/time.js';
import { state } from '../core/state.js';
import { api, esc, initials, dateKey, fmtDate, fmtMoney, fmtWhen, toCents } from '../core/util.js';

/* ---------------------------------- payroll ---------------------------------- */

const STATUS = { draft: ['Draft', 'pending'], final: ['Issued', 'approved'], void: ['Voided', 'denied'] };
const statusTag = (s) => `<span class="status-tag ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const hrs = (ms) => (ms / 3600000).toFixed(2);
const short = (d) => fmtDate(d, { month: 'short', day: 'numeric' });

function adminOnly() {
  if (state.me.role === 'admin') return true;
  location.hash = '#/pay';
  return false;
}

export async function renderPayroll() {
  if (!adminOnly()) return;
  const { people, runs, key_in_env: keyInEnv, time_zone: tz, time_zone_set: tzSet } = await api('/api/payroll');
  const waiting = people.filter((p) => p.bank_status === 'pending');
  const s = state.settings;
  const bankReady = s.ach_bank_name && s.ach_bank_routing && s.ach_origin_id && s.ach_company_id;
  const noRate = people.filter((p) => !p.rate_cents).length;

  shell('Payroll', `
    ${waiting.map((p) => `
      <div class="review-banner row">
        <span class="grow"><b>${esc(p.name)}</b> entered a ${esc(p.kind)} account ending <b>${esc(p.last4)}</b> in the name of ${esc(p.holder)}.
        Call or ask them in person before confirming.</span>
        <button class="btn small" data-verify="${p.id}">Confirm</button>
      </div>`).join('')}
    ${tzSet ? '' : `<div class="review-banner">Days are being counted in <b>${esc(tz)}</b> time because <b>APP_TZ</b> isn't set on the server. The wrong zone can put hours on the wrong day and change overtime.</div>`}
    <button class="btn" id="new-run">Start a payroll</button>
    <p class="hint">Builds paystubs from the approved timesheet. If Paychex still runs your payroll, keep issuing paystubs and deposits there: running both would pay and report people twice.</p>

    <div class="section-title">Payrolls</div>
    ${runs.length ? runs.map((r) => `
      <button class="card row ts-person" data-run="${r.id}">
        <span class="grow">
          <div style="font-weight:700">${short(r.period_start)} – ${fmtDate(r.period_end)}</div>
          <div class="sub">Pay date ${fmtDate(r.pay_date)} · ${r.people} ${r.people === 1 ? 'person' : 'people'} · ${fmtMoney(r.net_cents)} net</div>
        </span>${statusTag(r.status)}<span class="sub">›</span>
      </button>`).join('') : '<div class="empty"><div class="big">💵</div>No payrolls yet</div>'}

    <div class="section-title">Setup</div>
    <button class="card row ts-person" id="setup-company">
      <span class="grow"><div style="font-weight:700">Company details</div>
        <div class="sub">${s.employer_name && s.employer_address ? esc(`${s.employer_name}, ${s.employer_address}`) : 'Legal name and address — required on every paystub'}</div></span><span class="sub">›</span>
    </button>
    <button class="card row ts-person" id="setup-bank">
      <span class="grow"><div style="font-weight:700">Company bank for direct deposit</div>
        <div class="sub">${bankReady ? `${esc(s.ach_bank_name)} — ready to make deposit files` : 'Not set up — ask your bank for ACH origination'}</div></span><span class="sub">›</span>
    </button>
    ${keyInEnv ? '' : '<p class="hint">⚠️ Bank numbers are encrypted, but the key sits in the same folder as the database. Set <b>PAYROLL_KEY</b> on the server so a copied backup can\'t be read.</p>'}

    <div class="section-title">Hourly rates${noRate ? ` · ${noRate} not set` : ''}</div>
    ${people.map((p) => `
      <div class="card row">
        <span class="avatar lg" style="background:${esc(p.color)}">${esc(initials(p.name))}</span>
        <span class="grow"><div style="font-weight:700">${esc(p.name)}</div>
          <div class="sub">${p.bank_status === 'verified' ? `Direct deposit ••${esc(p.last4)}` : p.bank_status ? 'Bank account not confirmed yet' : 'Paid by check'}</div></span>
        <input class="rate-input" data-rate="${p.id}" inputmode="decimal" aria-label="Hourly rate for ${esc(p.name)}" placeholder="$0.00" value="${p.rate_cents ? (p.rate_cents / 100).toFixed(2) : ''}">
      </div>`).join('')}
  `, { back: () => { location.hash = '#/more'; } });

  document.getElementById('new-run').onclick = openNewRun;
  document.getElementById('setup-company').onclick = () => openSettingsForm('Company details', 'Printed on every paystub, as California requires.', [
    ['employer_name', 'Legal company name'], ['employer_address', 'Address (street, city, state, ZIP)'],
  ]);
  document.getElementById('setup-bank').onclick = () => openSettingsForm('Company bank', 'Ask your bank to turn on ACH origination for payroll (PPD credits). They will give you these four details.', [
    ['ach_bank_name', "Your bank's name"], ['ach_bank_routing', "Your bank's routing number"],
    ['ach_origin_id', 'Immediate origin ID'], ['ach_company_id', 'ACH company ID'],
  ]);
  document.querySelectorAll('[data-run]').forEach((b) => { b.onclick = () => { location.hash = `#/payroll/${b.dataset.run}`; }; });
  document.querySelectorAll('[data-verify]').forEach((b) => {
    b.onclick = async () => {
      const p = people.find((x) => x.id === Number(b.dataset.verify));
      if (!confirm(`Did ${p.name} tell you themselves that their account ends in ${p.last4}? Their pay will go there.`)) return;
      try {
        await api(`/api/payroll/people/${p.id}/verify-bank`, { method: 'POST', body: { last4: p.last4, updated_at: p.bank_updated_at } });
        toast('Confirmed for direct deposit');
      } catch (err) { toast(err.message); }
      render();
    };
  });
  document.querySelectorAll('[data-rate]').forEach((input) => {
    input.onchange = async () => {
      const cents = toCents(input.value || '0');
      try {
        if (cents === null) throw new Error('Enter a rate like 22.50');
        await api(`/api/payroll/people/${input.dataset.rate}/rate`, { method: 'PUT', body: { rate_cents: cents } });
        input.value = cents ? (cents / 100).toFixed(2) : '';
        toast('Rate saved');
      } catch (err) { toast(err.message); }
    };
  });
}

function openSettingsForm(title, sub, fields) {
  const modal = openModal(`
    <h3>${esc(title)}</h3><p class="sub">${esc(sub)}</p>
    <form id="ps-form">
      ${fields.map(([key, label]) => `<label for="${key}">${esc(label)}</label><input id="${key}" name="${key}" value="${esc(state.settings[key] || '')}">`).join('')}
      <div class="auth-error" id="ps-error" role="alert"></div>
      <div class="actions"><button type="button" class="btn secondary" id="ps-cancel">Cancel</button><button type="submit" class="btn">Save</button></div>
    </form>`);
  modal.querySelector('#ps-cancel').onclick = closeModal;
  modal.querySelector('#ps-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      state.settings = (await api('/api/settings', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) })).settings;
      closeModal(); toast('Saved'); render();
    } catch (err) { modal.querySelector('#ps-error').textContent = err.message; }
  };
}

function openNewRun() {
  // The last six finished pay periods, newest first.
  const current = periodStartFor(new Date(), state.settings.period_anchor);
  const periods = [1, 2, 3, 4, 5, 6].map((n) => {
    const from = new Date(current); from.setDate(from.getDate() - n * PERIOD_DAYS);
    const to = new Date(from); to.setDate(to.getDate() + PERIOD_DAYS - 1);
    return [dateKey(from), dateKey(to)];
  });
  const soon = new Date();
  do soon.setDate(soon.getDate() + 1); while ([0, 6].includes(soon.getDay()));
  const modal = openModal(`
    <h3>Start a payroll</h3>
    <form id="run-form">
      <label for="r-period">Pay period</label>
      <select id="r-period" name="period_start">${periods.map(([a, b]) => `<option value="${a}">${short(a)} – ${fmtDate(b)}</option>`).join('')}</select>
      <label for="r-date">Pay date</label><input id="r-date" name="pay_date" type="date" required value="${dateKey(soon)}">
      <p class="hint">Only approved punches count, so finish the timesheet first. For direct deposit, leave your bank enough lead time — usually two business days.</p>
      <div class="auth-error" id="run-error" role="alert"></div>
      <div class="actions"><button type="button" class="btn secondary" id="run-cancel">Cancel</button><button type="submit" class="btn">Build paystubs</button></div>
    </form>`);
  modal.querySelector('#run-cancel').onclick = closeModal;
  modal.querySelector('#run-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const { id } = await api('/api/payroll/runs', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      closeModal(); location.hash = `#/payroll/${id}`;
    } catch (err) { modal.querySelector('#run-error').textContent = err.message; }
  };
}

/* --------------------------------- one payroll -------------------------------- */

export async function renderRun(id) {
  if (!adminOnly()) return;
  const { run, stubs, exports, line_kinds: kinds } = await api(`/api/payroll/runs/${id}`);
  const draft = run.status === 'draft';
  const needsTax = (s) => s.federal_cents === null || s.state_cents === null;
  const left = stubs.filter(needsTax).length;
  const sum = (key) => stubs.reduce((n, s) => n + s[key], 0);
  const depositors = stubs.filter((s) => (exports.length ? s.deposit_last4 : s.bank_last4) && s.net_cents > 0);

  shell('Payroll', `
    <div class="card">
      <div class="row"><span class="grow"><div style="font-weight:700">${short(run.period_start)} – ${fmtDate(run.period_end)}</div>
        <div class="sub">Pay date ${fmtDate(run.pay_date)}</div></span>${statusTag(run.status)}</div>
      <div class="pay-totals">
        <div><span class="sub">Gross</span><b>${fmtMoney(sum('gross_cents'))}</b></div>
        <div><span class="sub">Net pay</span><b>${fmtMoney(sum('net_cents'))}</b></div>
        <div><span class="sub">Direct deposit</span><b>${depositors.length} of ${stubs.length}</b></div>
      </div>
    </div>
    ${draft ? `<div class="review-banner ${left ? '' : 'ok'}">${left
      ? `<b>${left}</b> ${left === 1 ? 'person needs' : 'people need'} income tax withholding entered. Tap each one.`
      : '✓ Every paystub is ready to issue'}</div>` : ''}
    ${stubs.map((s) => `
      <button class="card row ts-person" data-stub="${s.id}">
        <span class="grow"><div style="font-weight:700">${esc(s.name)}</div>
          <div class="sub">${hrs(s.regular_ms + s.ot15_ms + s.ot20_ms)} h at ${fmtMoney(s.rate_cents)}${s.ot15_ms + s.ot20_ms ? ` · ${hrs(s.ot15_ms + s.ot20_ms)} h overtime` : ''} · ${fmtMoney(s.gross_cents)} gross</div></span>
        ${draft && needsTax(s) ? '<span class="pending-tag">Needs tax</span>' : `<span class="money">${fmtMoney(s.net_cents)}</span>`}<span class="sub">›</span>
      </button>`).join('')}
    ${draft ? `
      <button class="btn" id="run-issue" style="margin-top:10px" ${left ? 'disabled' : ''}>Issue paystubs</button>
      <div class="pay-actions"><button class="btn secondary" id="run-recalc">Recalculate hours</button><button class="btn danger" id="run-delete">Delete draft</button></div>` : ''}
    ${run.status === 'final' ? `
      <button class="btn" id="run-ach" style="margin-top:10px" ${depositors.length ? '' : 'disabled'}>Download direct deposit file</button>
      <p class="hint">${depositors.length
        ? `Pays ${depositors.length} ${depositors.length === 1 ? 'person' : 'people'} once you upload it to your bank. The app itself moves no money. Pay everyone else by check.`
        : 'Nobody on this payroll has a confirmed bank account, so pay by check.'}</p>
      ${exports.map((x) => `<p class="hint">Downloaded ${fmtWhen(x.created_at)} — ${x.entries} deposits, ${fmtMoney(x.total_cents)}</p>`).join('')}
      <button class="btn secondary" id="run-void" style="margin-top:14px">Void this payroll</button>` : ''}
  `, { back: () => { location.hash = '#/payroll'; } });

  const attempt = async (fn, done) => {
    try { await fn(); if (done) toast(done); render(); } catch (err) { toast(err.message); }
  };
  const on = (elId, fn) => { const el = document.getElementById(elId); if (el) el.onclick = fn; };
  document.querySelectorAll('[data-stub]').forEach((b) => {
    const stub = stubs.find((s) => s.id === Number(b.dataset.stub));
    b.onclick = () => (draft ? openStubEditor(stub, run, kinds) : openStubPdf(stub, run));
  });
  on('run-issue', () => {
    if (confirm(`Issue ${stubs.length} paystub${stubs.length === 1 ? '' : 's'}? Everyone is notified and can open theirs.`)) {
      attempt(() => api(`/api/payroll/runs/${id}/finalize`, { method: 'POST' }), 'Paystubs issued');
    }
  });
  on('run-recalc', () => attempt(() => api(`/api/payroll/runs/${id}/recalculate`, { method: 'POST' }), 'Hours updated from the timesheet'));
  on('run-delete', async () => {
    if (!confirm('Delete this draft?')) return;
    try { await api(`/api/payroll/runs/${id}`, { method: 'DELETE' }); location.hash = '#/payroll'; } catch (err) { toast(err.message); }
  });
  on('run-void', () => openPinPad('Enter your PIN to void this payroll', async (pin) => {
    await api(`/api/payroll/runs/${id}/void`, { method: 'POST', body: { pin } });
    closeModal();
    toast(exports.length ? 'Voided — if the deposit file is already at your bank, cancel it there too' : 'Payroll voided');
    render();
  }));
  on('run-ach', () => {
    const again = exports.length > 0;
    if (again && !confirm('You already downloaded this file. Uploading it twice pays everyone twice. Download another copy?')) return;
    openPinPad('Enter your PIN — this file has full bank numbers', async (pin) => {
      const failed = await saveFile(`/api/payroll/runs/${id}/ach`, `direct-deposit-${run.pay_date}.ach`, { pin, again });
      if (failed) throw new Error(failed.error);
      closeModal(); toast('Downloaded — upload it to your bank, then delete it'); render();
    });
  });
}

const openStubPdf = (stub, run) => openFile(`/api/paystubs/${stub.id}/pdf`, `paystub-${run.pay_date}-${stub.id}.pdf`);

function openStubEditor(stub, run, kinds) {
  const lines = stub.lines.map((l) => ({ ...l }));
  const money = (cents) => (cents === null || cents === undefined ? '' : (cents / 100).toFixed(2));
  const modal = openModal(`
    <h3>${esc(stub.name)}</h3>
    <p class="sub">${hrs(stub.regular_ms)} h regular${stub.ot15_ms ? ` · ${hrs(stub.ot15_ms)} h at 1.5×` : ''}${stub.ot20_ms ? ` · ${hrs(stub.ot20_ms)} h at 2×` : ''} · ${fmtMoney(stub.rate_cents)} an hour</p>
    <form id="stub-form">
      <label for="s-fed">Federal income tax to withhold</label>
      <input id="s-fed" name="federal" inputmode="decimal" placeholder="From IRS Pub. 15-T and their W-4" value="${money(stub.federal_cents)}">
      <label for="s-ca">California income tax to withhold</label>
      <input id="s-ca" name="state" inputmode="decimal" placeholder="From the EDD tables and their DE 4" value="${money(stub.state_cents)}">
      <p class="hint">Social Security, Medicare and SDI are worked out for you. Income tax depends on each person's forms, so take it from your accountant or the official calculators.</p>
      <div class="section-title">Extra lines</div>
      <div id="stub-lines"></div>
      <div class="row"><select id="line-kind" aria-label="Kind of line" class="grow">${Object.entries(kinds).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select>
        <button type="button" class="btn small secondary" id="line-add">Add line</button></div>
      <div class="pay-breakdown" id="stub-math"></div>
      <div class="auth-error" id="stub-error" role="alert"></div>
      <div class="actions"><button type="button" class="btn secondary" id="stub-preview">Preview PDF</button><button type="submit" class="btn">Save</button></div>
    </form>`, { wide: true });

  const math = (s) => {
    modal.querySelector('#stub-math').innerHTML = [
      ['Gross wages', s.gross_cents], ['Social Security', -s.ss_cents], ['Medicare', -s.medicare_cents], ['California SDI', -s.sdi_cents],
      ['Income tax', -((s.federal_cents || 0) + (s.state_cents || 0))],
      ...s.lines.filter((l) => l.kind === 'deduction').map((l) => [l.label, -l.cents]),
      ...s.lines.filter((l) => l.kind === 'reimbursement').map((l) => [l.label, l.cents]),
      ['Net pay', s.net_cents],
    ].map(([label, cents]) => `<div><span>${esc(label)}</span><b>${fmtMoney(cents || 0)}</b></div>`).join('');
  };
  const drawLines = () => {
    const box = modal.querySelector('#stub-lines');
    box.innerHTML = lines.map((l, i) => `
      <div class="row pay-line">
        <input class="grow" data-label="${i}" value="${esc(l.label)}" maxlength="50" aria-label="Line name">
        <input class="rate-input" data-cents="${i}" inputmode="decimal" value="${money(l.cents || null)}" placeholder="$0.00" aria-label="Amount">
        <button type="button" class="icon-btn" data-drop="${i}" aria-label="Remove line">✕</button>
      </div>`).join('');
    box.querySelectorAll('[data-label]').forEach((el) => { el.oninput = () => { lines[el.dataset.label].label = el.value; }; });
    box.querySelectorAll('[data-cents]').forEach((el) => { el.oninput = () => { lines[el.dataset.cents].cents = toCents(el.value); refresh(); }; });
    box.querySelectorAll('[data-drop]').forEach((el) => { el.onclick = () => { lines.splice(Number(el.dataset.drop), 1); drawLines(); refresh(); }; });
  };
  math(stub); drawLines();
  modal.querySelector('#line-add').onclick = () => {
    const kind = modal.querySelector('#line-kind').value;
    lines.push({ kind, label: kinds[kind].label, cents: null });
    drawLines();
  };

  const send = async (preview) => {
    const fd = new FormData(modal.querySelector('#stub-form'));
    const tax = (name) => {
      const raw = fd.get(name).trim();
      const cents = raw ? toCents(raw) : null;
      if (raw && cents === null) throw new Error('Enter withholding as an amount, like 85.20');
      return cents;
    };
    const { stub: saved } = await api(`/api/payroll/stubs/${stub.id}`, {
      method: 'PATCH', body: { federal_cents: tax('federal'), state_cents: tax('state'), lines: preview ? lines.filter((l) => l.cents) : lines, preview },
    });
    return saved;
  };
  const save = () => send(false);
  // Totals follow the typing. A half-typed amount is simply not counted yet.
  let timer;
  let turn = 0;
  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++turn;
      try { const s = await send(true); if (mine === turn) math(s); } catch {}
    }, 250);
  }
  for (const name of ['federal', 'state']) modal.querySelector(`[name=${name}]`).oninput = refresh;
  const guarded = (fn) => async (e) => {
    e.preventDefault();
    try { await fn(); } catch (err) { modal.querySelector('#stub-error').textContent = err.message; }
  };
  modal.querySelector('#stub-form').onsubmit = guarded(async () => { await save(); closeModal(); render(); });
  modal.querySelector('#stub-preview').onclick = guarded(async () => { math(await save()); openStubPdf(stub, run); });
}
