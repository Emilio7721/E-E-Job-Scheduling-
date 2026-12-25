import { isNative, disableNativePush } from './native.js';
import { positionName } from './people.js';
import { refreshChannels, updateBadges } from './realtime.js';
import { route, renderAuth } from './router.js';
import { $app, state } from './state.js';
import { esc, initials, api } from './util.js';

/* -------------------------------- app shell ------------------------------- */

const TABS = [
  { id: 'schedule', icon: '📅', label: 'Schedule' },
  { id: 'chat', icon: '💬', label: 'Chat' },
  { id: 'availability', icon: '📗', label: 'Availability' },
  { id: 'clock', icon: '⏱️', label: 'Clock' },
  { id: 'updates', icon: '📢', label: 'Updates' },
  { id: 'more', icon: '☰', label: 'More' },
];

// Views that live under the "More" hub still highlight the More tab.
const MORE_VIEWS = ['more', 'venues', 'team', 'forms', 'signed', 'place', 'timesheets', 'settings', 'notifications', 'hours', 'roles', 'positions', 'attire', 'checklists', 'checklist-subs', 'knowledge', 'texts', 'pay', 'payroll', 'tips'];

// The desktop sidebar. A phone has six tabs and a More hub; a desktop has room
// for the whole app at once, grouped the way the work is grouped, each entry
// with its own coloured tile so it can be found by shape rather than by reading.
const NAV_GROUPS = [
  {
    items: [
      { id: 'schedule', icon: '📅', label: 'Schedule', tone: '#f97316' },
      { id: 'availability', icon: '📗', label: 'Availability', tone: '#16a34a' },
      { id: 'team', icon: '👥', label: 'Team', tone: '#0ea5e9' },
      { id: 'venues', icon: '📍', label: 'Venues', tone: '#8b5cf6' },
    ],
  },
  {
    title: 'Communication',
    items: [
      { id: 'chat', icon: '💬', label: 'Chat', tone: '#10b981' },
      { id: 'updates', icon: '📢', label: 'Updates', tone: '#3b82f6' },
      { id: 'texts', icon: '✉️', label: 'Text Messages', tone: '#22c55e', admin: true },
      { id: 'knowledge', icon: '📖', label: 'Knowledge Base', tone: '#f43f5e' },
      { id: 'notifications', icon: '🔔', label: 'Notifications', tone: '#eab308' },
    ],
  },
  {
    title: 'Operations',
    items: [
      { id: 'clock', icon: '⏱️', label: 'Time Clock', tone: '#ef4444' },
      { id: 'forms', icon: '📄', label: 'Documents', tone: '#a855f7' },
      { id: 'checklists', icon: '📋', label: 'Checklists', tone: '#f59e0b' },
      { id: 'hours', icon: '🕐', label: 'Hours Requests', tone: '#0891b2' },
      { id: 'timesheets', icon: '🧾', label: 'Timesheets', tone: '#6366f1', admin: true },
      { id: 'payroll', icon: '💵', label: 'Payroll', tone: '#15803d', admin: true },
      { id: 'pay', icon: '💳', label: 'My Pay', tone: '#0d9488' },
      { id: 'tips', icon: '🙌', label: 'Tips', tone: '#0074de' },
      { id: 'attire', icon: '👔', label: 'Attire', tone: '#d946ef', admin: true },
    ],
  },
  {
    title: 'Setup',
    admin: true,
    items: [
      { id: 'roles', icon: '🧑‍🍳', label: 'Jobs', tone: '#84cc16' },
      { id: 'positions', icon: '🧩', label: 'Positions', tone: '#14b8a6' },
      { id: 'signed', icon: '📁', label: 'Signed Documents', tone: '#64748b' },
      { id: 'kiosk', icon: '🔢', label: 'Kiosk Mode', tone: '#475569' },
      { id: 'settings', icon: '⚙️', label: 'Settings', tone: '#6b7280' },
    ],
  },
];

// Sub-screens highlight (and take their heading icon from) the entry they hang off.
const NAV_PARENT = {
  'checklist-subs': 'checklists',
  place: 'forms',
  more: 'settings',
};

function navItem(view) {
  const id = NAV_PARENT[view] || view;
  for (const g of NAV_GROUPS) {
    const hit = g.items.find((i) => i.id === id);
    if (hit) return hit;
  }
  return null;
}

export function sidenavHTML(view) {
  const isAdmin = state.me?.role === 'admin';
  const active = NAV_PARENT[view] || view;
  return `
    <nav class="sidenav">
      <img class="sidenav-logo" src="/brand/logo.png" alt="E&amp;E Management">
      ${NAV_GROUPS.filter((g) => !g.admin || isAdmin).map((g) => `
        <div class="sidenav-group">
          ${g.title ? `<div class="sidenav-title">${g.title}</div>` : ''}
          ${g.items.filter((i) => !i.admin || isAdmin).map((i) => `
            <button data-tab="${i.id}" class="sidenav-item ${active === i.id ? 'active' : ''}">
              <span class="nav-tile" style="background:${i.tone}">${i.icon}</span>
              <span class="nav-label">${i.label}</span>
            </button>`).join('')}
        </div>`).join('')}
    </nav>`;
}

export function tabbarHTML(active, extraClass = '') {
  return `
    <nav class="tabbar ${extraClass}">
      ${TABS.map((t) => `
        <button data-tab="${t.id}" class="${active === t.id ? 'active' : ''}">
          <span class="tab-icon">${t.icon}</span>${t.label}
        </button>`).join('')}
    </nav>`;
}

export function bindTabbar() {
  document.querySelectorAll('[data-tab]').forEach((b) => {
    b.onclick = () => { location.hash = `#/${b.dataset.tab}`; };
  });
}

/* ------------------------------- quick search ------------------------------- */

// The desktop search box: one field over the whole app. It jumps to a screen, a
// teammate (straight into the DM) or a venue, so nothing is more than a
// keystroke and Enter away.
function quickSearchHits(query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const isAdmin = state.me.role === 'admin';
  const hits = [];
  for (const g of NAV_GROUPS) {
    if (g.admin && !isAdmin) continue;
    for (const i of g.items) {
      if (i.admin && !isAdmin) continue;
      if (i.label.toLowerCase().includes(q)) {
        hits.push({ icon: i.icon, tone: i.tone, label: i.label, sub: g.title || 'Screen', go: () => { location.hash = `#/${i.id}`; } });
      }
    }
  }
  for (const u of state.users) {
    if (u.id === state.me.id || !u.name.toLowerCase().includes(q)) continue;
    hits.push({
      icon: '👤', tone: u.color, label: u.name, sub: positionName(u) || 'Team member',
      go: async () => {
        try {
          const { channel } = await api('/api/channels/dm', { method: 'POST', body: { user_id: u.id } });
          await refreshChannels();
          location.hash = `#/chat/${channel.id}`;
        } catch { location.hash = '#/team'; }
      },
    });
  }
  for (const v of state.venues) {
    if (!v.name.toLowerCase().includes(q)) continue;
    hits.push({ icon: '📍', tone: v.color, label: v.name, sub: v.address || 'Venue', go: () => { location.hash = '#/venues'; } });
  }
  return hits.slice(0, 8);
}

function bindQuickSearch() {
  const box = document.getElementById('quick-search');
  const list = document.getElementById('quick-results');
  if (!box || !list) return;
  let hits = [];
  const close = () => { list.hidden = true; list.innerHTML = ''; };
  const draw = () => {
    hits = quickSearchHits(box.value);
    if (!hits.length) return close();
    list.innerHTML = hits.map((h, i) => `
      <button class="quick-hit" data-hit="${i}">
        <span class="nav-tile" style="background:${esc(h.tone || '#6b7280')}">${h.icon}</span>
        <span class="grow"><span class="quick-label">${esc(h.label)}</span><span class="sub">${esc(h.sub)}</span></span>
      </button>`).join('');
    list.hidden = false;
    list.querySelectorAll('[data-hit]').forEach((b) => {
      b.onmousedown = (e) => { e.preventDefault(); box.value = ''; close(); hits[Number(b.dataset.hit)].go(); };
    });
  };
  box.oninput = draw;
  box.onfocus = draw;
  box.onblur = () => setTimeout(close, 120);
  box.onkeydown = (e) => {
    if (e.key === 'Enter' && hits.length) { e.preventDefault(); box.value = ''; close(); hits[0].go(); }
    if (e.key === 'Escape') { box.value = ''; close(); box.blur(); }
  };
}

export async function signOut() {
  if (!confirm('Sign out of E&E?')) return;
  // Stop this phone's alerts first: the next person to sign in may not be you.
  if (isNative()) await disableNativePush().catch(() => {});
  await api('/api/auth/logout', { method: 'POST' });
  state.live?.stop();
  state.me = null;
  location.hash = '';
  renderAuth();
}

/* One shell for both shapes of the app. A phone gets the title bar and the
   bottom tabs it always had; a desktop gets the sidebar, a search field across
   the top, and the screen laid out as a titled panel — the same markup, sorted
   out in CSS, so no screen has to know which it is being viewed on.
   `fab` is the screen's primary action: a floating ＋ on a phone, a labelled
   button in the panel header on a desktop (pass a string to name it). */
export function shell(title, contentHTML, { back = null, fab = null } = {}) {
  const { view } = route();
  const tab = MORE_VIEWS.includes(view) ? 'more' : view;
  const item = navItem(view);
  const fabButton = fab
    ? `<button class="fab" id="fab"><span class="fab-plus">＋</span><span class="fab-label">${esc(typeof fab === 'string' ? fab : 'New')}</span></button>`
    : '';
  $app.innerHTML = `
    ${sidenavHTML(view)}
    ${back !== 'none' ? `
    <header class="topbar">
      ${back ? `<button class="icon-btn" id="back-btn">←</button>` : ''}
      <h2>${esc(title)}</h2>
      <div class="topsearch">
        <span class="topsearch-ico">🔍</span>
        <input id="quick-search" type="search" placeholder="Search anything" autocomplete="off" aria-label="Search the app">
        <div class="quick-results" id="quick-results" hidden></div>
      </div>
      <button class="user-chip" id="signout-btn" title="Sign out">
        <span class="avatar" style="background:${esc(state.me?.color || '#888')}">${esc(initials(state.me?.name || '?'))}</span>
        <span class="user-name">${esc(state.me?.name || '')}</span>
        <span class="user-power">⏻</span>
      </button>
    </header>` : ''}
    <div class="main" id="main">
      <div class="page">
        <div class="page-head">
          <span class="nav-tile lg" style="background:${item?.tone || 'var(--brand)'}">${item?.icon || '✳️'}</span>
          <h3 class="page-title">${esc(title)}</h3>
          ${fabButton}
        </div>
        <div class="page-body">${contentHTML}</div>
      </div>
    </div>
    ${tabbarHTML(tab)}`;
  bindTabbar();
  bindQuickSearch();
  const backBtn = document.getElementById('back-btn');
  if (backBtn) backBtn.onclick = back;
  const signoutBtn = document.getElementById('signout-btn');
  if (signoutBtn) signoutBtn.onclick = signOut;
  updateBadges();
}
