import { render } from '../core/router.js';
import { contactOf } from '../core/session.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, initials, api } from '../core/util.js';

/* ---------------------------------- team ----------------------------------- */

export function renderTeam() {
  const isAdmin = state.me.role === 'admin';
  shell('Team', `
    ${state.users.map((u) => `
      <div class="card row team-row">
        <span class="avatar lg" style="background:${esc(u.color)}">${esc(initials(u.name))}</span>
        <span class="grow">
          <div style="font-weight:700">${esc(u.name)} ${u.id === state.me.id ? '<span class="sub">(you)</span>' : ''}</div>
          <div class="sub">${esc(contactOf(u))}</div>
        </span>
        <span class="role-tag">${esc(state.positions.find((r) => r.id === u.position_id)?.name || (u.role === 'admin' ? 'Admin' : 'Member'))}</span>
        ${isAdmin ? `<button class="icon-btn" data-edit-user="${u.id}" title="Edit">✏️</button>` : ''}
      </div>`).join('')}
    ${isAdmin ? `<button class="btn secondary" id="import-worker-ids" style="margin-bottom:14px">📋 Import Paychex Worker IDs</button>` : ''}
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px">Invite your team</div>
      <p class="hint">Share this app's link with your team — they sign up with their email and instantly appear here, in chat, and in the schedule.</p>
    </div>
  `, { back: () => { location.hash = '#/more'; } });
  document.querySelectorAll('[data-edit-user]').forEach((b) => {
    b.onclick = () => openUserModal(state.users.find((u) => u.id === Number(b.dataset.editUser)));
  });
  const importBtn = document.getElementById('import-worker-ids');
  if (importBtn) importBtn.onclick = openWorkerIdImport;
}

// Accepts a pasted Paychex roster. Handles the "All Active Employees" export
// layout (a name line followed by "ID 120") as well as plain "Name, 120" lines.
function parseWorkerRoster(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const entries = [];
  const isNoise = (l) => (
    /^--\s*\d+\s*of\s*\d+\s*--$/i.test(l)
    || /^[A-Z]{1,3}$/.test(l)
    || l.includes('@')
    || /^E&E Management/i.test(l)
    || /^All Active Employees/i.test(l)
    || !/[a-z]/i.test(l)
  );

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // "Name, 120" or "Name<tab>120"
    const inline = line.match(/^(.+?)[,\t;]\s*(?:ID\s*)?([A-Za-z0-9]{1,10})$/i);
    if (inline && /[a-z]/i.test(inline[1]) && !/^ID$/i.test(inline[1].trim())) {
      // Guard against "Last, First" being read as a name/id pair.
      if (!/^[A-Za-z]+$/.test(inline[2]) || /\d/.test(inline[2])) {
        entries.push({ name: inline[1].trim(), worker_id: inline[2] });
        continue;
      }
    }

    // The PDF layout: a standalone "ID 120" line preceded by the name.
    const idLine = line.match(/^ID\s+([A-Za-z0-9]{1,10})$/i);
    if (!idLine) continue;
    for (let j = i - 1; j >= 0 && j >= i - 4; j--) {
      if (isNoise(lines[j])) continue;
      entries.push({ name: lines[j], worker_id: idLine[1] });
      break;
    }
  }
  return entries;
}

function openWorkerIdImport() {
  const modal = openModal(`
    <h3>Import Paychex Worker IDs</h3>
    <p class="sub">Open your Paychex <b>All Active Employees</b> list, select all and copy, then paste it below. Lines like <b>Name, 120</b> work too.</p>
    <textarea id="roster-text" rows="7" placeholder="Acosta, Damian&#10;ID 120&#10;Adamzadeh, David&#10;ID 151"></textarea>
    <div id="roster-preview" class="sub" style="margin-top:10px"></div>
    <div class="actions">
      <button type="button" class="btn secondary" id="roster-cancel">Cancel</button>
      <button type="button" class="btn" id="roster-import" disabled>Import</button>
    </div>
  `);
  const textarea = modal.querySelector('#roster-text');
  const preview = modal.querySelector('#roster-preview');
  const importBtn = modal.querySelector('#roster-import');
  let entries = [];

  textarea.oninput = () => {
    entries = parseWorkerRoster(textarea.value);
    importBtn.disabled = entries.length === 0;
    preview.innerHTML = entries.length
      ? `Found <b>${entries.length}</b> employee${entries.length === 1 ? '' : 's'} — e.g. ${esc(entries[0].name)} → ${esc(entries[0].worker_id)}`
      : (textarea.value.trim() ? 'No employees found in that text yet.' : '');
  };

  modal.querySelector('#roster-cancel').onclick = closeModal;
  importBtn.onclick = async () => {
    importBtn.disabled = true; importBtn.textContent = 'Importing…';
    try {
      const r = await api('/api/users/worker-ids/import', { method: 'POST', body: { entries } });
      state.users = (await api('/api/users')).users;
      showRosterResult(r);
    } catch (err) {
      toast(err.message);
      importBtn.disabled = false; importBtn.textContent = 'Import';
    }
  };
}

function showRosterResult(r) {
  const { counts, ambiguous, skipped } = r;
  openModal(`
    <h3>Worker IDs imported</h3>
    <div class="detail-rows" style="margin-top:10px">
      <div class="detail-row"><span class="detail-ico">✅</span><span><b>${counts.assigned}</b> matched to people already in the app</span></div>
      <div class="detail-row"><span class="detail-ico">⏳</span><span><b>${counts.pending}</b> saved for later — they get their ID automatically when they sign up</span></div>
      ${counts.ambiguous ? `<div class="detail-row"><span class="detail-ico">⚠️</span><span><b>${counts.ambiguous}</b> matched more than one team member, so they were left alone:<div class="sub">${ambiguous.slice(0, 8).map((a) => esc(a.name)).join(', ')}</div></span></div>` : ''}
      ${counts.skipped ? `<div class="detail-row"><span class="detail-ico">🚫</span><span><b>${counts.skipped}</b> skipped:<div class="sub">${skipped.slice(0, 8).map((x) => `${esc(x.name || '?')} (${esc(x.reason)})`).join(', ')}</div></span></div>` : ''}
    </div>
    <div class="actions"><button class="btn" id="roster-done">Done</button></div>
  `).querySelector('#roster-done').onclick = () => { closeModal(); render(); };
}

async function removeTeamMember(user) {
  if (!confirm(`Remove ${user.name} from the team?\n\nThey lose access immediately and their timesheet history is deleted. Export payroll first if you still need their hours.`)) return false;
  try {
    await api(`/api/users/${user.id}`, { method: 'DELETE' });
    state.users = (await api('/api/users')).users;
    toast(`${user.name} removed`);
    return true;
  } catch (err) { toast(err.message); return false; }
}

function openUserModal(user) {
  const isSelf = user.id === state.me.id;
  const modal = openModal(`
    <h3>${esc(user.name)}</h3>
    <p class="sub">${esc(contactOf(user))}</p>
    <form id="user-form">
      <label>Position</label>
      <select name="position_id" id="position-select">
        <option value="">No position</option>
        ${state.positions.map((r) => `<option value="${r.id}" ${user.position_id === r.id ? 'selected' : ''}>${esc(r.name)}${r.is_admin ? ' (admin)' : ''}</option>`).join('')}
      </select>
      <p class="hint">Access follows the position: those marked (admin) make the person an admin. Manage them in More → Positions.<br>Currently: <b>${user.role === 'admin' ? 'Admin' : 'Member'}</b>${isSelf ? ' (you)' : ''}</p>
      <div class="card row" style="box-shadow:none;border:1px solid var(--line);margin:12px 0 0">
        <span class="grow">
          <div style="font-weight:700">Phone notifications</div>
          <div class="sub">${user.devices ? `✅ ${user.devices} device${user.devices === 1 ? '' : 's'} registered` : '⚠️ No device registered — they need to open the app and turn notifications on'}</div>
        </span>
        ${user.devices && !isSelf ? '<button type="button" class="btn small secondary" id="push-test-user">Test</button>' : ''}
      </div>
      <label>Paychex Worker ID</label>
      <input name="worker_id" maxlength="10" placeholder="Payroll ID" value="${esc(user.worker_id || '')}">
      <p class="hint">Matched against your Paychex roster when someone signs up.</p>
      <label>Clock-in PIN</label>
      <div class="row">
        <span class="pin-value" id="pin-view">${esc(user.pin || '—')}</span>
        <button class="btn small secondary" type="button" id="regen-pin">Generate new PIN</button>
      </div>
      <div class="actions">
        ${isSelf ? '' : '<button type="button" class="btn danger" id="remove-user">Remove</button>'}
        <button type="submit" class="btn">Save</button>
      </div>
    </form>
  `);
  const removeBtn = modal.querySelector('#remove-user');
  if (removeBtn) removeBtn.onclick = async () => {
    if (await removeTeamMember(user)) { closeModal(); render(); }
  };
  modal.querySelector('#regen-pin').onclick = async () => {
    if (!confirm(`Give ${user.name} a new PIN? The old one stops working immediately.`)) return;
    const { pin } = await api(`/api/users/${user.id}`, { method: 'PATCH', body: { new_pin: true } });
    modal.querySelector('#pin-view').textContent = pin;
    state.users = (await api('/api/users')).users;
    toast('New PIN generated');
  };
  const posSel = modal.querySelector('#position-select');
  const pushTest = modal.querySelector('#push-test-user');
  if (pushTest) pushTest.onclick = async () => {
    try {
      await api(`/api/push/test/${user.id}`, { method: 'POST' });
      toast(`Test sent to ${user.name}`);
    } catch (err) { toast(err.message); }
  };

  modal.querySelector('#user-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api(`/api/users/${user.id}`, {
        method: 'PATCH',
        body: {
          position_id: posSel.value ? Number(posSel.value) : null,
          worker_id: new FormData(e.target).get('worker_id') || '',
        },
      });
      state.users = (await api('/api/users')).users;
      closeModal(); render();
    } catch (err) { toast(err.message); }
  };
}
