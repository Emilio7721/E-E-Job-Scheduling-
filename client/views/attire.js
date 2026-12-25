import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { toast, openModal, closeModal } from '../core/ui.js';
import { esc, fmtDay, api } from '../core/util.js';

/* ---------------------------------- attire ---------------------------------- */

export async function renderAttire() {
  if (state.me.role !== 'admin') { location.hash = '#/schedule'; return; }
  const { attire } = await api('/api/attire');
  state.attire = attire;
  const isAdmin = state.me.role === 'admin';

  // What the signed-in person is expected to wear next.
  const now = Date.now();
  const upcoming = state.shifts
    .filter((sh) => sh.attire_name && new Date(sh.ends_at) > now
      && sh.assignees.some((a) => a.id === state.me.id))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];

  shell('Attire', `
    ${upcoming ? `
      <div class="card next-attire">
        <div class="sub">For your next job · ${fmtDay(upcoming.starts_at)}</div>
        <div style="font-weight:800;font-size:17px;margin:3px 0">👔 ${esc(upcoming.attire_name)}</div>
        <div class="sub">${esc(upcoming.title)}${upcoming.venue_name ? ` · ${esc(upcoming.venue_name)}` : ''}</div>
      </div>` : ''}
    ${attire.length ? `<div class="attire-grid">${attire.map((a) => `
      <button class="attire-card" data-attire="${a.id}">
        ${a.has_photo
          ? `<img src="/api/attire/${a.id}/photo" alt="${esc(a.name)}" loading="lazy">`
          : `<span class="attire-swatch" style="background:${esc(a.color)}">👔</span>`}
        <span class="attire-name">${esc(a.name)}</span>
        ${a.description ? `<span class="sub attire-desc">${esc(a.description)}</span>` : ''}
      </button>`).join('')}</div>`
      : `<div class="empty"><div class="big">👔</div>No attire set up yet${isAdmin ? '<br>Tap ＋ to add one (e.g. Black Formal, Banquet Whites)' : ''}</div>`}
  `, { fab: isAdmin && 'New outfit', back: () => { location.hash = '#/more'; } });

  if (isAdmin) document.getElementById('fab').onclick = () => openAttireModal();
  document.querySelectorAll('[data-attire]').forEach((b) => {
    b.onclick = () => openAttireDetail(attire.find((a) => a.id === Number(b.dataset.attire)));
  });
}

export function openAttireDetail(item) {
  if (!item) return;
  const isAdmin = state.me.role === 'admin';
  const modal = openModal(`
    <h3>${esc(item.name)}</h3>
    ${item.has_photo ? `<img class="attire-full" src="/api/attire/${item.id}/photo" alt="${esc(item.name)}">` : ''}
    ${item.description ? `<p style="margin-top:12px;white-space:pre-wrap">${esc(item.description)}</p>` : '<p class="sub" style="margin-top:12px">No extra details.</p>'}
    <div class="actions">
      ${isAdmin ? '<button class="btn secondary" id="attire-edit">Edit</button>' : ''}
      <button class="btn ${isAdmin ? 'secondary' : ''}" id="attire-close">Close</button>
    </div>
  `);
  modal.querySelector('#attire-close').onclick = closeModal;
  const edit = modal.querySelector('#attire-edit');
  if (edit) edit.onclick = () => { closeModal(); openAttireModal(item); };
}

function openAttireModal(item = null) {
  const colors = ['#a8862c', '#1f2937', '#0ea5e9', '#059669', '#dc2626', '#7c3aed', '#db2777'];
  let color = item?.color || colors[0];
  let photo;  // undefined = unchanged, null = cleared, string = new data URL

  const modal = openModal(`
    <h3>${item ? 'Edit attire' : 'New attire'}</h3>
    <form id="attire-form">
      <label>Name</label>
      <input name="name" required placeholder="e.g. Black Formal" value="${esc(item?.name || '')}">
      <label>What to wear</label>
      <textarea name="description" rows="3" placeholder="Black button-up, black slacks, black non-slip shoes, no visible logos…">${esc(item?.description || '')}</textarea>
      <label>Photo (optional)</label>
      <input type="file" id="attire-photo" accept="image/jpeg,image/png">
      <div id="attire-photo-preview">
        ${item?.has_photo ? `<img class="attire-full" src="/api/attire/${item.id}/photo" alt=""><button type="button" class="btn small danger" id="attire-photo-clear" style="margin-top:8px">Remove photo</button>` : ''}
      </div>
      <label>Color</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${colors.map((c) => `<button type="button" data-color="${c}" style="width:34px;height:34px;border-radius:50%;background:${c};outline:${color === c ? '3px solid var(--text)' : 'none'};outline-offset:2px"></button>`).join('')}
      </div>
      <div class="actions">
        ${item ? '<button type="button" class="btn danger" id="attire-delete">Delete</button>' : ''}
        <button type="submit" class="btn">${item ? 'Save' : 'Add attire'}</button>
      </div>
    </form>
  `);

  modal.querySelectorAll('[data-color]').forEach((b) => {
    b.onclick = () => {
      color = b.dataset.color;
      modal.querySelectorAll('[data-color]').forEach((x) => { x.style.outline = 'none'; });
      b.style.outline = '3px solid var(--text)'; b.style.outlineOffset = '2px';
    };
  });

  const fileInput = modal.querySelector('#attire-photo');
  const preview = modal.querySelector('#attire-photo-preview');
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) { toast('Photos must be under 4 MB'); fileInput.value = ''; return; }
    photo = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read that photo'));
      reader.readAsDataURL(file);
    });
    preview.innerHTML = `<img class="attire-full" src="${photo}" alt="">`;
  };
  const clearBtn = modal.querySelector('#attire-photo-clear');
  if (clearBtn) clearBtn.onclick = () => { photo = null; preview.innerHTML = '<p class="sub">Photo removed on save.</p>'; };

  const del = modal.querySelector('#attire-delete');
  if (del) del.onclick = async () => {
    if (!confirm('Delete this attire? Jobs already using it keep their label.')) return;
    await api(`/api/attire/${item.id}`, { method: 'DELETE' });
    closeModal(); render();
  };

  modal.querySelector('#attire-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = { name: fd.get('name'), description: fd.get('description') || '', color };
    if (photo !== undefined) body.photo = photo;
    try {
      await api(item ? `/api/attire/${item.id}` : '/api/attire', { method: item ? 'PATCH' : 'POST', body });
      state.attire = (await api('/api/attire')).attire;
      closeModal(); toast(item ? 'Attire updated' : 'Attire added');
      render();
    } catch (err) { toast(err.message); }
  };
}
