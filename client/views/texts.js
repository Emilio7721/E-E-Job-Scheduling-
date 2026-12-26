import { peoplePickerHTML, bindPeoplePicker } from '../core/people.js';
import { phonePreviewHTML, bindPhonePreview } from '../core/preview.js';
import { render } from '../core/router.js';
import { fmtPhone } from '../core/session.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, initials, api } from '../core/util.js';

/* ------------------------------- text messages ------------------------------- */

/* One message from the office number, out to every phone on the team, now or at
   a time you pick. The screen is the record of what went where: who sent it,
   how many it reached, and what it cost. */

const TEXT_STATUS = {
  delivered: { label: 'Delivered', tone: 'accepted' },
  app: { label: 'Sent in app', tone: 'accepted' },
  queued: { label: 'Queued', tone: 'pending' },
  sending: { label: 'Sending', tone: 'pending' },
  failed: { label: 'Failed', tone: 'declined' },
  no_number: { label: 'No number', tone: 'pending' },
  canceled: { label: 'Canceled', tone: 'declined' },
};

// 160 GSM-7 characters a segment, 70 once the text needs unicode — the same
// arithmetic the server bills on, so the estimate matches the invoice.
function smsSegments(body) {
  const text = String(body || '');
  if (!text.length) return 0;
  const unicode = /[^\x00-\x7F]/.test(text);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

export function money(n) {
  const value = Number(n) || 0;
  return value && value < 0.01 ? `$${value.toFixed(5)}` : `$${value.toFixed(2)}`;
}

function fmtStamp(iso) {
  if (!iso) return '';
  const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : iso + 'Z');
  return d.toLocaleString([], { month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function deliveryRate(msg) {
  if (!msg.recipients) return { pct: 0, cls: 'none' };
  const pct = Math.round((msg.delivered / msg.recipients) * 100);
  return { pct, cls: pct === 100 ? 'good' : pct > 0 ? 'part' : 'none' };
}

export async function renderTexts() {
  if (state.me.role !== 'admin') { location.hash = '#/schedule'; return; }
  const [{ messages }, config] = await Promise.all([api('/api/texts'), api('/api/texts/config')]);
  state.textConfig = config;

  const banner = config.configured
    ? `<div class="review-banner ok">📲 Texts go out from <b>${esc(config.from_number)}</b> to ${config.reachable} of ${config.headcount} team members with a mobile number on file.</div>`
    : `<div class="review-banner">📲 No texting account connected yet — messages reach the team as a notification in the app instead. Add <b>TWILIO_ACCOUNT_SID</b>, <b>TWILIO_AUTH_TOKEN</b> and a sending number to send real texts.</div>`;

  const rows = messages.map((m) => {
    const rate = deliveryRate(m);
    const scheduled = m.status === 'scheduled';
    return `
      <tr class="row-link" data-text="${m.id}">
        <td class="cell-main" data-label="Date & time">
          ${esc(fmtStamp(m.sent_at || m.scheduled_at || m.created_at))}
          ${scheduled ? '<span class="status-tag pending" style="margin-left:6px">Scheduled</span>' : ''}
          ${m.status === 'canceled' ? '<span class="status-tag denied" style="margin-left:6px">Canceled</span>' : ''}
        </td>
        <td class="cell-who" data-label="Sent by">
          <span class="avatar" style="background:${esc(m.sent_by_color || '#888')}">${esc(initials(m.sent_by_name || '?'))}</span>
          ${esc(m.sent_by_name || 'Removed user')}
        </td>
        <td class="cell-via" data-label="Sent via">${config.configured ? 'Text Messages' : 'App notification'}</td>
        <td class="cell-msg" data-label="Message"><span class="msg-snippet">${esc(m.body)}</span></td>
        <td class="cell-people" data-label="Recipients">${m.recipients} user${m.recipients === 1 ? '' : 's'}</td>
        <td data-label="Delivered to">${m.sent_at ? `<span class="rate ${rate.cls}">${rate.pct}%</span>` : '—'}</td>
        <td class="cell-num" data-label="Price">${money(m.price)}</td>
      </tr>`;
  }).join('');

  shell('Text messages', `
    ${banner}
    ${messages.length ? `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date &amp; time</th><th>Sent by</th><th>Sent via</th><th>Message</th>
              <th>Recipients</th><th>Delivered to</th><th class="cell-num">Price</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`
      : `<div class="empty"><div class="big">✉️</div>No messages sent yet<br>Write one and it lands on every phone at once.</div>`}
  `, { back: () => { location.hash = '#/more'; }, fab: 'New message' });

  document.getElementById('fab').onclick = () => openTextComposer();
  document.querySelectorAll('[data-text]').forEach((row) => {
    row.onclick = () => openTextDetail(Number(row.dataset.text));
  });
}

async function openTextDetail(id) {
  const { message, recipients } = await api(`/api/texts/${id}`);
  const rate = deliveryRate(message);
  const modal = openModal(`
    <h3>${esc(message.body.slice(0, 60))}${message.body.length > 60 ? '…' : ''}</h3>
    <p class="sub">${esc(fmtStamp(message.sent_at || message.scheduled_at || message.created_at))}${
      message.status === 'scheduled' ? ' · scheduled' : ''}</p>

    <div class="card" style="margin-top:12px;white-space:pre-wrap">${esc(message.body)}</div>

    <div class="detail-rows">
      <div class="detail-row"><span class="detail-ico">👤</span><span>Sent by</span><b>${esc(message.sent_by_name || 'Removed user')}</b></div>
      <div class="detail-row"><span class="detail-ico">📶</span><span>Delivered to</span>
        ${message.sent_at
          ? `<b class="rate ${rate.cls}">${rate.pct}% · ${message.delivered} of ${message.recipients}</b>`
          : `<b>${message.status === 'canceled' ? 'Canceled before sending' : 'Not sent yet'}</b>`}
      </div>
      <div class="detail-row"><span class="detail-ico">👥</span><span>Recipients</span><b>${message.recipients} user${message.recipients === 1 ? '' : 's'}</b></div>
      <div class="detail-row"><span class="detail-ico">💲</span><span>Cost</span><b>${money(message.price)}</b></div>
      <div class="detail-row"><span class="detail-ico">✉️</span><span>Length</span><b>${message.body.length} chars · ${message.segments} segment${message.segments === 1 ? '' : 's'}</b></div>
    </div>

    <div class="section-title">Recipients</div>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>Name</th><th>Mobile phone</th><th>Status</th><th class="cell-num">Price</th></tr></thead>
        <tbody>
          ${recipients.map((r) => {
            const spec = TEXT_STATUS[r.status] || { label: r.status, tone: 'pending' };
            return `
            <tr>
              <td class="cell-main cell-who" data-label="Name">
                <span class="avatar" style="background:${esc(r.user_color || '#888')}">${esc(initials(r.name || '?'))}</span>
                ${esc(r.name)}
              </td>
              <td data-label="Mobile phone">${esc(fmtPhone(r.phone) || '—')}</td>
              <td data-label="Status">
                <span class="status-tag ${spec.tone === 'accepted' ? 'approved' : spec.tone === 'declined' ? 'denied' : 'pending'}">${esc(spec.label)}</span>
                ${r.error ? `<div class="sub">${esc(r.error)}</div>` : ''}
              </td>
              <td class="cell-num" data-label="Price">${money(r.price)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>

    <div class="actions">
      <button type="button" class="btn danger" id="text-delete">${message.status === 'scheduled' ? 'Cancel send' : 'Delete record'}</button>
      <button type="button" class="btn secondary" id="text-close">Close</button>
    </div>
  `, { wide: true });

  modal.querySelector('#text-close').onclick = closeModal;
  modal.querySelector('#text-delete').onclick = async () => {
    const scheduled = message.status === 'scheduled';
    if (!confirm(scheduled ? 'Cancel this scheduled message?' : 'Delete this message record?')) return;
    try {
      await api(`/api/texts/${id}`, { method: 'DELETE' });
      closeModal();
      toast(scheduled ? 'Send canceled' : 'Record deleted');
      render();
    } catch (err) { toast(err.message); }
  };
}

function openTextComposer() {
  const config = state.textConfig || { configured: false, price: 0, reachable: 0, headcount: state.users.length };
  const selected = new Set();          // empty = the whole team
  let audience = 'all';
  let timing = 'now';

  // Default a scheduled send to the next round hour, so the pickers open on
  // something sensible rather than on midnight.
  const soon = new Date(Date.now() + 60 * 60 * 1000);
  soon.setMinutes(0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  const defaultDate = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}`;
  const defaultTime = `${pad(soon.getHours())}:${pad(soon.getMinutes())}`;

  const modal = openModal(`
    <h3>New message</h3>
    <p class="sub">${config.configured
      ? `Sent as a text from ${esc(config.from_number)}.`
      : 'Delivered in the app as a notification — connect a texting account to send real texts.'}</p>

    <div class="editor-split">
      <div class="editor-main">
        <label>Who gets it</label>
        <div class="filter-row">
          <button type="button" class="pill active" data-aud="all">Everyone (${config.headcount})</button>
          <button type="button" class="pill" data-aud="some">Pick people</button>
        </div>
        <div id="tx-people" hidden>
          ${peoplePickerHTML(state.users, selected, { id: 'tx', placeholder: 'Search by name or position…' })}
        </div>

        <label>Message</label>
        <textarea id="tx-body" rows="5" maxlength="1600" placeholder="Hello — most of the schedule has been dropped for the month…"></textarea>
        <div class="sub" id="tx-count" style="margin-top:6px"></div>

        <label style="margin-top:14px">When</label>
        <div class="filter-row">
          <button type="button" class="pill active" data-when="now">Send now</button>
          <button type="button" class="pill" data-when="later">Schedule</button>
        </div>
        <div id="tx-schedule" hidden>
          <div class="row" style="gap:10px;align-items:flex-end">
            <span class="grow"><label style="margin-top:0">Date</label><input type="date" id="tx-date" value="${defaultDate}"></span>
            <span class="grow"><label style="margin-top:0">Time</label><input type="time" id="tx-time" value="${defaultTime}"></span>
          </div>
          <p class="hint">Held until then, and sent automatically — you don't have to be online.</p>
        </div>
      </div>

      <div class="editor-side">
        ${phonePreviewHTML('tx-preview', {
          title: config.configured ? config.from_number : 'E&E Management',
          subtitle: 'Text message',
          reset: false,
        })}
      </div>
    </div>

    <div class="actions">
      <button type="button" class="btn secondary" id="tx-cancel">Cancel</button>
      <button type="button" class="btn" id="tx-send">Send now</button>
    </div>
  `, { wide: true });

  const body = modal.querySelector('#tx-body');
  const count = modal.querySelector('#tx-count');
  const sendBtn = modal.querySelector('#tx-send');
  const preview = bindPhonePreview(
    modal.querySelector('#tx-preview'),
    () => (body.value.trim()
      ? `<div class="sms-bubble">${esc(body.value)}</div>`
      : '<p class="phone-empty">Type the message and it appears here, the way it lands on their phone.</p>')
  );

  const audienceCount = () => (audience === 'all' ? config.headcount : selected.size);
  const refresh = () => {
    const segments = smsSegments(body.value);
    const people = audienceCount();
    const cost = config.configured ? segments * (config.price || 0) * people : 0;
    count.textContent = `${body.value.length} characters · ${segments} segment${segments === 1 ? '' : 's'} · `
      + `${people} recipient${people === 1 ? '' : 's'}`
      + (config.configured ? ` · about ${money(cost)}` : '');
    sendBtn.textContent = timing === 'later' ? 'Schedule message' : 'Send now';
    preview.repaint();
  };

  bindPeoplePicker(modal, selected, { id: 'tx', onChange: () => refresh() });

  body.oninput = refresh;
  modal.querySelectorAll('[data-aud]').forEach((b) => {
    b.onclick = () => {
      audience = b.dataset.aud;
      modal.querySelectorAll('[data-aud]').forEach((x) => x.classList.toggle('active', x === b));
      modal.querySelector('#tx-people').hidden = audience === 'all';
      refresh();
    };
  });
  modal.querySelectorAll('[data-when]').forEach((b) => {
    b.onclick = () => {
      timing = b.dataset.when;
      modal.querySelectorAll('[data-when]').forEach((x) => x.classList.toggle('active', x === b));
      modal.querySelector('#tx-schedule').hidden = timing === 'now';
      refresh();
    };
  });

  modal.querySelector('#tx-cancel').onclick = closeModal;
  sendBtn.onclick = async () => {
    const text = body.value.trim();
    if (!text) return toast('Write the message first');
    if (audience === 'some' && !selected.size) return toast('Pick who it goes to');

    let scheduled_at = null;
    if (timing === 'later') {
      const date = modal.querySelector('#tx-date').value;
      const time = modal.querySelector('#tx-time').value;
      if (!date || !time) return toast('Pick the date and time to send it');
      const at = new Date(`${date}T${time}`);
      if (Number.isNaN(at.getTime())) return toast('That date and time is not valid');
      if (at.getTime() <= Date.now()) return toast('Pick a time in the future');
      scheduled_at = at.toISOString();
    }

    sendBtn.disabled = true;
    try {
      const out = await api('/api/texts', {
        method: 'POST',
        body: { body: text, scheduled_at, user_ids: audience === 'all' ? null : [...selected] },
      });
      closeModal();
      toast(out.scheduled
        ? `Scheduled for ${out.recipients} recipient${out.recipients === 1 ? '' : 's'}`
        : `Sending to ${out.recipients} recipient${out.recipients === 1 ? '' : 's'}…`);
      render();
    } catch (err) {
      sendBtn.disabled = false;
      toast(err.message);
    }
  };

  refresh();
}
