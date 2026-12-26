import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { render } from '../core/router.js';
import { isNative } from '../core/native.js';
import { openModal, closeModal, toast } from '../core/ui.js';
import { api, esc, dateKey, fmtDate, fmtMoney, toCents } from '../core/util.js';

/* ----------------------------------- tips ----------------------------------- */

// The code a guest scans. Printing gives a clean table card: print CSS hides
// everything except the .tip-card.
export function showTipCode(link, title, subtitle = '') {
  const modal = openModal(`
    <div class="tip-card">
      <img src="/brand/logo.png" alt="E&amp;E Management">
      <h3>${esc(title)}</h3>
      ${subtitle ? `<p class="sub">${esc(subtitle)}</p>` : ''}
      <div class="tip-qr" role="img" aria-label="QR code for the tip page">${link.qr}</div>
      <p class="sub">Scan with your phone camera to tip with Venmo</p>
    </div>
    <div class="actions">
      <button class="btn secondary" id="tip-copy">${navigator.share ? 'Share link' : 'Copy link'}</button>
      ${isNative() ? '' : '<button class="btn secondary" id="tip-print">Print</button>'}
      <button class="btn" id="tip-close">Done</button>
    </div>`);
  modal.querySelector('#tip-copy').onclick = async () => {
    try {
      if (navigator.share) await navigator.share({ title, url: link.url });
      else { await navigator.clipboard.writeText(link.url); toast('Link copied'); }
    } catch (err) { if (err.name !== 'AbortError') toast(link.url); }
  };
  const print = modal.querySelector('#tip-print'); // a phone app's web view has no printing
  if (print) print.onclick = () => window.print();
  modal.querySelector('#tip-close').onclick = closeModal;
}

export async function renderTips() {
  const isAdmin = state.me.role === 'admin';
  const { on, profile, log, link } = await api('/api/tips');
  const year = String(new Date().getFullYear());
  const total = log.filter((t) => t.date.startsWith(year)).reduce((n, t) => n + t.cents, 0);

  shell('Tips', `
    ${isAdmin ? `
      <div class="card settings-row">
        <div class="grow">
          <div style="font-weight:700">Guest tipping</div>
          <div class="sub">${on ? 'On — QR codes work for guests' : 'Off — tip pages are closed to guests'}</div>
        </div>
        <button class="toggle ${on ? 'on' : ''}" id="tips-toggle" role="switch" aria-checked="${on}" aria-label="Guest tipping"><span class="knob"></span></button>
      </div>` : ''}
    ${!on && !isAdmin ? '<div class="review-banner">Guest tipping is turned off right now. You can still save your Venmo and log tips.</div>' : ''}

    <div class="section-title">My Venmo</div>
    <form class="card" id="venmo-form">
      <label for="venmo" style="margin-top:0">Venmo username</label>
      <input id="venmo" name="venmo" value="${esc(profile ? `@${profile.venmo}` : '')}" placeholder="@your-name" autocapitalize="off" autocorrect="off" spellcheck="false">
      <label class="check-label"><input type="checkbox" name="enabled" ${!profile || profile.enabled ? 'checked' : ''}> Let guests tip me</label>
      <p class="hint">Guests see your first name and Venmo username. Tips go straight from them to you — the company never holds the money.</p>
      <button class="btn" type="submit" style="margin-top:12px">Save</button>
    </form>
    ${link ? '<button class="btn secondary" id="my-code" style="margin-top:10px">Show my tip QR code</button>' : ''}
    ${on ? '<p class="hint">For one code that covers the whole crew, open a job on the schedule.</p>' : ''}

    <div class="section-title">Tips I received · ${fmtMoney(total)} this year</div>
    <form class="card tip-log-form" id="tip-log-form">
      <div><label for="tip-date" style="margin-top:0">Day</label><input id="tip-date" name="date" type="date" value="${dateKey(new Date())}" max="${dateKey(new Date())}" required></div>
      <div><label for="tip-amount" style="margin-top:0">Amount</label><input id="tip-amount" name="amount" inputmode="decimal" placeholder="$0.00" required></div>
      <button class="btn" type="submit">Add</button>
    </form>
    <p class="hint">Venmo can't report payments back to this app, so add what you receive here, cash included. Tips are taxable income: they appear on your paystub, where taxes are worked out on them.</p>
    ${log.length ? log.map((t) => `
      <div class="card row">
        <span class="grow"><div style="font-weight:700">${fmtMoney(t.cents)}</div><div class="sub">${fmtDate(t.date)}</div></span>
        <button class="btn small secondary" data-del-tip="${t.id}">Remove</button>
      </div>`).join('') : ''}
  `, { back: () => { location.hash = '#/more'; } });

  const attempt = async (fn, done) => {
    try { await fn(); if (done) toast(done); render(); } catch (err) { toast(err.message); }
  };
  const toggle = document.getElementById('tips-toggle');
  if (toggle) toggle.onclick = () => attempt(async () => {
    state.settings = (await api('/api/settings', { method: 'PUT', body: { tips_enabled: on ? '0' : '1' } })).settings;
  }, on ? 'Guest tipping is off' : 'Guest tipping is on');
  document.getElementById('venmo-form').onsubmit = (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    attempt(() => api('/api/tips/profile', { method: 'PUT', body: { venmo: fd.get('venmo'), enabled: fd.has('enabled') } }), 'Saved');
  };
  document.getElementById('tip-log-form').onsubmit = (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    attempt(() => api('/api/tips/log', { method: 'POST', body: { date: fd.get('date'), cents: toCents(fd.get('amount')) } }), 'Tip added');
  };
  const code = document.getElementById('my-code');
  if (code) code.onclick = () => showTipCode(link, `Tip ${state.me.name.split(' ')[0]}`);
  document.querySelectorAll('[data-del-tip]').forEach((b) => {
    b.onclick = () => attempt(() => api(`/api/tips/log/${b.dataset.delTip}`, { method: 'DELETE' }));
  });
}
