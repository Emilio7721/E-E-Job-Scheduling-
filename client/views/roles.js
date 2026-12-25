import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { esc, api } from '../core/util.js';

/* ---------------------------------- roles ----------------------------------- */

export async function renderRoles() {
  if (state.me.role !== 'admin') { location.hash = '#/more'; return; }
  const { roles } = await api('/api/roles');
  state.roles = roles;
  shell('Jobs', `
    <p class="hint" style="margin-bottom:12px">Jobs your team works (Server, Bar Back, Set Up…). Used when scheduling and when clocking out — the job changes shift to shift. Someone's <b>main</b> job is their position: pull this whole list into <b>Positions</b> from that page.</p>
    ${roles.length ? roles.map((r) => `
      <div class="card row">
        <span class="venue-icon" style="background:var(--brand-soft);color:var(--text)">🧑‍🍳</span>
        <span class="grow" style="font-weight:700">${esc(r.name)}</span>
        <button class="icon-btn" data-edit-role="${r.id}">✏️</button>
        <button class="icon-btn" data-del-role="${r.id}">🗑️</button>
      </div>`).join('') : '<div class="empty"><div class="big">🧑‍🍳</div>No jobs yet — tap ＋ to add Server, Bar Back, Set Up…</div>'}
  `, { back: () => { location.hash = '#/more'; }, fab: 'New job type' });

  document.getElementById('fab').onclick = async () => {
    const name = prompt('New job name (e.g. Server, Bar Back):');
    if (!name?.trim()) return;
    await api('/api/roles', { method: 'POST', body: { name } });
    render();
  };
  document.querySelectorAll('[data-edit-role]').forEach((b) => {
    b.onclick = async () => {
      const role = roles.find((r) => r.id === Number(b.dataset.editRole));
      const name = prompt('Rename job:', role.name);
      if (!name?.trim() || name === role.name) return;
      await api(`/api/roles/${role.id}`, { method: 'PATCH', body: { name } });
      render();
    };
  });
  document.querySelectorAll('[data-del-role]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Delete this job? Past timesheet entries keep their label.')) return;
      await api(`/api/roles/${b.dataset.delRole}`, { method: 'DELETE' });
      render();
    };
  });
}
