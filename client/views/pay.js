import { shell } from '../core/shell.js';
import { render } from '../core/router.js';
import { openFile } from '../core/files.js';
import { openModal, closeModal, toast } from '../core/ui.js';
import { openPinPad } from '../core/pinpad.js';
import { state } from '../core/state.js';
import { api, esc, fmtDate, fmtMoney } from '../core/util.js';

/* ----------------------------------- my pay ---------------------------------- */

export async function renderPay() {
  const { stubs, account } = await api('/api/me/pay');
  shell('My Pay', `
    <div class="section-title">Direct deposit</div>
    <div class="card row pay-account">
      <span class="grow">
        ${account ? `
          <div style="font-weight:700">${account.kind === 'savings' ? 'Savings' : 'Checking'} ending ${esc(account.last4)}</div>
          <div class="sub">${account.status === 'verified'
            ? 'Confirmed — your pay can go here'
            : 'Waiting for the office to confirm it with you. Until then you are paid the usual way.'}</div>`
          : '<div style="font-weight:700">Not set up</div><div class="sub">Add a bank account to be paid by direct deposit.</div>'}
      </span>
      ${account ? '<button class="btn small secondary" id="bank-remove">Remove</button>' : ''}
      <button class="btn small ${account ? 'secondary' : ''}" id="bank-edit">${account ? 'Change' : 'Add'}</button>
    </div>

    <div class="section-title">Paystubs</div>
    ${stubs.length ? stubs.map((s) => `
      <button class="card row ts-person" data-stub="${s.id}" data-date="${s.pay_date}">
        <span class="grow">
          <div style="font-weight:700">${fmtDate(s.pay_date)}</div>
          <div class="sub">${fmtDate(s.period_start, { month: 'short', day: 'numeric' })} – ${fmtDate(s.period_end, { month: 'short', day: 'numeric' })} · ${fmtMoney(s.gross_cents)} gross${s.deposit_last4 ? ` · deposited to ••${esc(s.deposit_last4)}` : ''}</div>
        </span>
        <span class="money">${fmtMoney(s.net_cents)}</span><span class="sub">PDF</span>
      </button>`).join('') : '<div class="empty"><div class="big">💳</div>Your paystubs will appear here once payroll is issued.</div>'}
  `, { back: () => { location.hash = '#/more'; } });

  document.getElementById('bank-edit').onclick = openBankForm;
  const remove = document.getElementById('bank-remove');
  if (remove) remove.onclick = () => openPinPad('Enter your PIN to remove this account', async (pin) => {
    await api('/api/me/bank', { method: 'DELETE', body: { pin } });
    closeModal(); toast('Bank account removed'); render();
  });
  document.querySelectorAll('[data-stub]').forEach((b) => {
    b.onclick = () => openFile(`/api/paystubs/${b.dataset.stub}/pdf`, `paystub-${b.dataset.date}.pdf`);
  });
}

function openBankForm() {
  const modal = openModal(`
    <h3>Direct deposit account</h3>
    <p class="sub">Both numbers are at the bottom of a check, or in your bank's app.</p>
    <form id="bank-form" autocomplete="off">
      <label for="b-holder">Name on the account</label><input id="b-holder" name="holder" required maxlength="60" value="${esc(state.me.name)}">
      <label for="b-kind">Account type</label>
      <select id="b-kind" name="kind"><option value="checking">Checking</option><option value="savings">Savings</option></select>
      <label for="b-routing">Routing number</label><input id="b-routing" name="routing" required inputmode="numeric" placeholder="9 digits">
      <label for="b-account">Account number</label><input id="b-account" name="account" required inputmode="numeric">
      <label for="b-again">Account number again</label><input id="b-again" name="account_again" required inputmode="numeric">
      <label for="b-pin">Your PIN</label><input id="b-pin" name="pin" type="password" required inputmode="numeric" maxlength="5">
      <div class="auth-error" id="bank-error" role="alert"></div>
      <p class="hint">Your number is encrypted and never shown again, only its last 4 digits. The office will check the account with you before any pay goes to it.</p>
      <div class="actions">
        <button type="button" class="btn secondary" id="bank-cancel">Cancel</button>
        <button type="submit" class="btn">Save account</button>
      </div>
    </form>`);
  modal.querySelector('#bank-cancel').onclick = closeModal;
  modal.querySelector('#bank-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/me/bank', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
      closeModal(); toast('Saved — the office will confirm it with you'); render();
    } catch (err) { modal.querySelector('#bank-error').textContent = err.message; }
  };
}
