import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { toast } from '../core/ui.js';
import { esc, api } from '../core/util.js';

/* -------------------------------- positions --------------------------------- */

export async function renderPositions() {
  if (state.me.role !== 'admin') { location.hash = '#/more'; return; }
  const [{ positions }, { roles }] = await Promise.all([api('/api/positions'), api('/api/roles')]);
  state.positions = positions;
  state.roles = roles;

  // Every job should be available as a position: a position is someone's main
  // job, while the job they work changes shift to shift.
  const have = new Set(positions.map((p) => p.name.trim().toLowerCase()));
  const missing = roles.filter((r) => r.name.trim() && !have.has(r.name.trim().toLowerCase()));

  shell('Positions', `
    <p class="hint" style="margin-bottom:12px">A position is someone's <b>main job</b> — assign it in <b>Team</b>. The job they actually work changes shift to shift, so that's picked per job when scheduling. New positions are <b>member</b> level — tap the Member button to grant admin permission, which promotes everyone holding it.</p>
    ${roles.length ? `<div class="card">
      <div style="font-weight:700">${missing.length ? 'Bring the job list over' : 'Every job is a position ✓'}</div>
      <div class="sub" style="margin:3px 0 ${missing.length ? '10px' : '0'}">${missing.length
        ? `${missing.length} of your ${roles.length} job${roles.length === 1 ? '' : 's'} ${missing.length === 1 ? 'is' : 'are'} not a position yet: ${esc(missing.slice(0, 6).map((r) => r.name).join(', '))}${missing.length > 6 ? `, +${missing.length - 6} more` : ''}`
        : `All ${roles.length} job${roles.length === 1 ? '' : 's'} from <b>Jobs</b> can be set as someone's main position.`}</div>
      ${missing.length ? `<button class="btn small" id="import-jobs">Add ${missing.length} job${missing.length === 1 ? '' : 's'} as positions</button>` : ''}
    </div>` : ''}
    ${positions.length ? positions.map((r) => `
      <div class="card row">
        <span class="grow">
          <div style="font-weight:700">${esc(r.name)}</div>
          <div class="sub">${r.is_admin ? 'Grants admin access' : 'Member access'}</div>
        </span>
        <button class="btn small ${r.is_admin ? '' : 'secondary'}" data-adm-pos="${r.id}">${r.is_admin ? 'Admin ✓' : 'Member'}</button>
        <button class="icon-btn" data-edit-pos="${r.id}">✏️</button>
        <button class="icon-btn" data-del-pos="${r.id}">🗑️</button>
      </div>`).join('') : '<div class="empty"><div class="big">👥</div>No positions yet — tap ＋ to add e.g. Operations Manager, Shift Lead…</div>'}
  `, { back: () => { location.hash = '#/more'; }, fab: 'New position' });

  document.getElementById('fab').onclick = async () => {
    const name = prompt('New position name (e.g. Operations Manager, Shift Lead):');
    if (!name?.trim()) return;
    // New positions are member-level; grant admin from the list when needed.
    await api('/api/positions', { method: 'POST', body: { name, is_admin: false } });
    toast('Position added as member level');
    render();
  };
  const importBtn = document.getElementById('import-jobs');
  if (importBtn) importBtn.onclick = async () => {
    importBtn.disabled = true;
    try {
      const { added } = await api('/api/positions/import-jobs', { method: 'POST' });
      toast(added ? `${added} job${added === 1 ? '' : 's'} added as positions` : 'Positions already cover every job');
    } catch (err) { toast(err.message); }
    render();
  };
  document.querySelectorAll('[data-adm-pos]').forEach((b) => {
    b.onclick = async () => {
      const position = positions.find((r) => r.id === Number(b.dataset.admPos));
      const grant = !position.is_admin;
      if (!confirm(grant
        ? `Give ADMIN permission to "${position.name}"? Everyone holding it becomes an admin.`
        : `Remove admin permission from "${position.name}"? Everyone holding it becomes a regular member.`)) return;
      try {
        await api(`/api/positions/${position.id}`, { method: 'PATCH', body: { is_admin: grant } });
        toast(grant ? 'Position now grants admin access' : 'Position is member-level now');
      } catch (err) { toast(err.message); }
      state.users = (await api('/api/users')).users;
      render();
    };
  });
  document.querySelectorAll('[data-edit-pos]').forEach((b) => {
    b.onclick = async () => {
      const position = positions.find((r) => r.id === Number(b.dataset.editPos));
      const name = prompt('Rename position:', position.name);
      if (!name?.trim() || name === position.name) return;
      await api(`/api/positions/${position.id}`, { method: 'PATCH', body: { name } });
      render();
    };
  });
  document.querySelectorAll('[data-del-pos]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Delete this position? People holding it keep their current access level.')) return;
      await api(`/api/positions/${b.dataset.delPos}`, { method: 'DELETE' });
      state.users = (await api('/api/users')).users;
      render();
    };
  });
}
