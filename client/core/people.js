import { state } from './state.js';
import { esc, initials, api } from './util.js';

/* ---------------------------- people picker -------------------------------- */

// Someone's position is their main job; what they work on a given shift is set
// per job when scheduling, so the picker shows the position as context.
export function positionName(user) {
  return state.positions.find((p) => p.id === user.position_id)?.name || '';
}

// Search box + filtered, multi-select list of people. Returns markup; pair it
// with bindPeoplePicker() to keep `selected` in sync as the admin types.
// Typing matches the name *or* the position, so searching "Server" surfaces
// everyone who holds that position.
export function peoplePickerHTML(people, selected, { id = 'picker', placeholder = 'Search by name or position…' } = {}) {
  return `
    <input class="picker-search" id="${id}-search" type="search" autocomplete="off" placeholder="${esc(placeholder)}">
    <div class="assignee-list" id="${id}-list">
      ${people.map((u) => {
        const pos = positionName(u);
        return `
        <button type="button" class="opt ${selected.has(u.id) ? 'on' : ''}" data-user="${u.id}"
          data-name="${esc(u.name.toLowerCase())}" data-search="${esc(`${u.name} ${pos}`.toLowerCase())}">
          <span class="avatar" style="background:${esc(u.color)}">${esc(initials(u.name))}</span>
          <span class="grow">
            <span class="opt-name">${esc(u.name)}</span>
            ${pos ? `<span class="opt-pos">${esc(pos)}</span>` : ''}
          </span>
          <span class="opt-note"></span>
          <span class="check">✓</span>
        </button>`;
      }).join('')}
    </div>
    <div class="picker-empty" id="${id}-empty" hidden>No one matches that name or position.</div>`;
}

// Greys out anyone who can't work the times currently in the form.
export async function markPickerConflicts(root, { id = 'picker', starts_at, ends_at, shift_id = null }) {
  const options = [...root.querySelectorAll(`#${id}-list [data-user]`)];
  if (!starts_at || !ends_at || new Date(ends_at) <= new Date(starts_at)) return;
  let conflicts = [];
  try {
    ({ conflicts } = await api('/api/shifts/check-conflicts', {
      method: 'POST',
      body: { assignee_ids: options.map((o) => Number(o.dataset.user)), starts_at, ends_at, shift_id },
    }));
  } catch { return; }

  const byUser = new Map(conflicts.map((c) => [c.user_id, c]));
  for (const opt of options) {
    const clash = byUser.get(Number(opt.dataset.user));
    const note = opt.querySelector('.opt-note');
    opt.classList.toggle('unavailable', !!clash);
    opt.title = clash ? clash.message : '';
    note.textContent = clash ? (clash.kind === 'unavailable' ? 'Unavailable' : 'Already booked') : '';
  }
}

// `onChange` fires after each tick/untick, for callers that show a running
// count of who the thing is going to.
export function bindPeoplePicker(root, selected, { id = 'picker', onChange = null } = {}) {
  const search = root.querySelector(`#${id}-search`);
  const empty = root.querySelector(`#${id}-empty`);
  const options = [...root.querySelectorAll(`#${id}-list [data-user]`)];

  // Matches the name or the position, so "bar" finds Bar Backs as well as Barbara.
  const filter = () => {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    for (const opt of options) {
      const match = !q || opt.dataset.search.includes(q);
      opt.hidden = !match;
      if (match) shown++;
    }
    empty.hidden = shown > 0;
  };
  search.oninput = filter;

  for (const opt of options) {
    opt.onclick = () => {
      const uid = Number(opt.dataset.user);
      selected.has(uid) ? selected.delete(uid) : selected.add(uid);
      opt.classList.toggle('on');
      onChange?.(selected);
    };
  }
  return filter;
}
