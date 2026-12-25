import { render, route } from '../core/router.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, dateKey, fmtTime, fmtDay, api } from '../core/util.js';

/* ------------------------------ hours requests ------------------------------ */

export function openHourRequestModal() {
  const today = dateKey(new Date());
  const modal = openModal(`
    <h3>Request hours</h3>
    <p class="sub">For time you worked but didn't clock — sent to a manager for approval.</p>
    <form id="hours-form">
      <label>Venue / job</label>
      <select name="venue_id">
        <option value="">No venue</option>
        ${state.venues.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}
      </select>
      <label>Job</label>
      <select name="role_id">
        <option value="">No job</option>
        ${state.roles.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}
      </select>
      <label>Date</label><input name="date" type="date" required value="${today}">
      <div style="display:flex;gap:10px">
        <span style="flex:1"><label>Starts</label><input name="start" type="time" required value="09:00"></span>
        <span style="flex:1"><label>Ends</label><input name="end" type="time" required value="17:00"></span>
      </div>
      <label>Note (optional)</label><textarea name="note" rows="2" placeholder="Attach a note to your request…"></textarea>
      <p class="hint">All requests are sent for a manager's approval.</p>
      <div class="actions"><button type="submit" class="btn">Send for approval</button></div>
    </form>
  `);
  modal.querySelector('#hours-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const starts = new Date(`${fd.get('date')}T${fd.get('start')}`);
    let ends = new Date(`${fd.get('date')}T${fd.get('end')}`);
    if (ends <= starts) ends = new Date(ends.getTime() + 24 * 3600000); // overnight shift
    try {
      await api('/api/hour-requests', {
        method: 'POST',
        body: {
          venue_id: fd.get('venue_id') ? Number(fd.get('venue_id')) : null,
          role_id: fd.get('role_id') ? Number(fd.get('role_id')) : null,
          starts_at: starts.toISOString(),
          ends_at: ends.toISOString(),
          note: fd.get('note') || '',
        },
      });
      closeModal(); toast('Sent for approval ✅');
      if (route().view === 'hours') render();
    } catch (err) { toast(err.message); }
  };
}

export async function renderHours() {
  const { requests } = await api('/api/hour-requests');
  const isAdmin = state.me.role === 'admin';
  const pending = requests.filter((r) => r.status === 'pending');
  const rest = requests.filter((r) => r.status !== 'pending');

  const reqCard = (r) => {
    const hours = ((new Date(r.ends_at) - new Date(r.starts_at)) / 3600000).toFixed(1);
    return `
    <div class="card row">
      <span style="font-size:24px">🕐</span>
      <span class="grow">
        <div style="font-weight:700">${isAdmin ? esc(r.user_name) + ' · ' : ''}${hours}h</div>
        <div class="sub">${fmtDay(r.starts_at)} · ${fmtTime(r.starts_at)} – ${fmtTime(r.ends_at)}</div>
        ${r.venue_name || r.role_name ? `<div class="sub">${[r.role_name, r.venue_name].filter(Boolean).map(esc).join(' @ ')}</div>` : ''}
        ${r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}
      </span>
      ${r.status === 'pending' && isAdmin ? `
        <button class="btn small" data-decide-hours="approved" data-id="${r.id}">✓</button>
        <button class="btn small danger" data-decide-hours="denied" data-id="${r.id}">✗</button>` : `
        <span class="status-tag ${r.status}">${r.status}</span>`}
      ${r.status === 'pending' && !isAdmin && r.user_id === state.me.id ? `<button class="icon-btn" data-cancel-hours="${r.id}" title="Withdraw">🗑️</button>` : ''}
    </div>`;
  };

  shell('Hours Requests', `
    ${pending.length ? `<div class="section-title">Pending${isAdmin ? ' approval' : ''}</div>${pending.map(reqCard).join('')}` : ''}
    <div class="section-title">History</div>
    ${rest.length ? rest.map(reqCard).join('') : '<div class="empty"><div class="big">🕐</div>No hours requests yet.<br>Approved requests land straight in the timesheet.</div>'}
  `, { back: () => { location.hash = '#/more'; }, fab: 'Submit hours' });

  document.getElementById('fab').onclick = () => openHourRequestModal();
  document.querySelectorAll('[data-decide-hours]').forEach((b) => {
    b.onclick = async () => {
      await api(`/api/hour-requests/${b.dataset.id}/decide`, { method: 'POST', body: { status: b.dataset.decideHours } });
      toast(b.dataset.decideHours === 'approved' ? 'Approved — added to the timesheet' : 'Request denied');
      render();
    };
  });
  document.querySelectorAll('[data-cancel-hours]').forEach((b) => {
    b.onclick = async () => {
      await api(`/api/hour-requests/${b.dataset.cancelHours}`, { method: 'DELETE' });
      render();
    };
  });
}
