import { loadShifts } from './shifts.js';
import { render, route } from './router.js';
import { state } from './state.js';
import { toast } from './ui.js';
import { api } from './util.js';

/* ------------------------------- realtime -------------------------------- */

export function connectEvents() {
  if (state.es) state.es.close();
  const es = new EventSource('/api/events');
  state.es = es;
  es.addEventListener('message', (e) => {
    const { channel_id, message } = JSON.parse(e.data);
    if (state.chatChannel?.id === channel_id && route().view === 'chat') {
      state.chatMessages.push(message);
      import('../views/chat.js').then((m) => m.renderChatMessages());
      api(`/api/channels/${channel_id}/messages`).catch(() => {}); // mark read
    }
    refreshChannels();
  });
  es.addEventListener('shifts', () => { if (route().view === 'schedule') loadShifts().then(render); });
  es.addEventListener('venues', () => refreshVenues());
  es.addEventListener('channels', () => refreshChannels());
  for (const [event, views] of Object.entries({
    time: ['clock', 'timesheets'], forms: ['forms'], posts: ['updates'],
    hours: ['hours'], roles: ['roles'], positions: ['positions', 'team'], users: ['team'], settings: ['timesheets'],
    checklists: ['checklists', 'checklist-subs'], knowledge: ['knowledge'],
    attire: ['attire', 'schedule'], availability: ['availability', 'schedule'],
    texts: ['texts'], payroll: ['pay', 'payroll'],
  })) {
    es.addEventListener(event, () => { if (views.includes(route().view)) render(); });
  }
  es.addEventListener('notification', (e) => {
    const n = JSON.parse(e.data);
    state.notifications.unshift({ ...n, read: 0, created_at: new Date().toISOString() });
    toast(n.title);
    updateBadges();
  });
  es.onerror = () => { es.close(); if (state.es === es) setTimeout(() => { if (state.me && state.es === es) connectEvents(); }, 4000); };
}

export async function refreshChannels() {
  try {
    const { channels } = await api('/api/channels');
    state.channels = channels;
    updateBadges();
    if (route().view === 'chat' && !route().arg) render();
  } catch {}
}

export async function refreshVenues() {
  try {
    const { venues } = await api('/api/venues');
    state.venues = venues;
    if (route().view === 'venues') render();
  } catch {}
}

function unreadChatCount() {
  return state.channels.reduce((n, c) => n + (c.unread || 0), 0);
}

function unreadNotifCount() {
  return state.notifications.filter((n) => !n.read).length;
}

// The bottom bar and the desktop sidebar both carry [data-tab] buttons, so every
// match is updated — not just the first one in the document.
export function updateBadges() {
  for (const [tab, count] of [['chat', unreadChatCount()], ['updates', unreadNotifCount()]]) {
    document.querySelectorAll(`[data-tab="${tab}"]`).forEach((btn) => {
      const badge = btn.querySelector('.tab-badge');
      if (count && !badge) btn.insertAdjacentHTML('beforeend', `<span class="tab-badge">${count}</span>`);
      else if (count && badge) badge.textContent = count;
      else badge?.remove();
    });
  }
}
