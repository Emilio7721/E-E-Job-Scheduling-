import { loadShifts } from './shifts.js';
import { render, route } from './router.js';
import { state } from './state.js';
import { toast } from './ui.js';
import { api } from './util.js';

/* ------------------------------- realtime -------------------------------- */

const handlers = {
  message({ channel_id, message }) {
    if (state.chatChannel?.id === channel_id && route().view === 'chat') {
      state.chatMessages.push(message);
      import('../views/chat.js').then((m) => m.renderChatMessages());
      api(`/api/channels/${channel_id}/messages`).catch(() => {}); // mark read
    }
    refreshChannels();
  },
  shifts() { if (route().view === 'schedule') loadShifts().then(render); },
  venues: () => refreshVenues(),
  channels: () => refreshChannels(),
  notification(n) {
    state.notifications.unshift({ ...n, read: 0, created_at: new Date().toISOString() });
    toast(n.title);
    updateBadges();
  },
};
// Everything else simply redraws the screens that show it.
const screens = {
  time: ['clock', 'timesheets'], forms: ['forms'], posts: ['updates'],
  hours: ['hours'], roles: ['roles'], positions: ['positions', 'team'], users: ['team'], settings: ['timesheets'],
  checklists: ['checklists', 'checklist-subs'], knowledge: ['knowledge'],
  attire: ['attire', 'schedule'], availability: ['availability', 'schedule'],
  texts: ['texts'], payroll: ['pay', 'payroll'],
};

// One connection, kept open for as long as someone is signed in.
export function connectEvents() {
  state.live?.stop();
  let stopped = false;
  let socket;
  let tries = 0;
  let heard = 0;
  let retry;
  function open() {
    clearTimeout(retry);
    heard = Date.now();
    const ws = socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/live`);
    ws.onopen = () => { if (tries) refreshChannels(); tries = 0; heard = Date.now(); };
    ws.onmessage = ({ data }) => {
      heard = Date.now();
      if (data === 'pong') return;
      const { event, data: detail } = JSON.parse(data);
      if (handlers[event]) handlers[event](detail);
      else if (screens[event]?.includes(route().view)) render();
    };
    ws.onclose = () => {
      if (stopped || ws !== socket) return;
      // A little longer each time, and never everyone at the same moment.
      retry = setTimeout(open, Math.min(60000, 2000 * 2 ** tries++) * (0.5 + Math.random()));
    };
  }
  function check() {
    if (Date.now() - heard > 60000 && socket.readyState <= 1) { tries ||= 1; socket.close(); open(); } // the line went dead without saying so
    else if (socket.readyState === 1) socket.send('ping');
  }
  const timer = setInterval(check, 25000);
  const wake = () => { // back from the lock screen: don't sit out the wait
    if (document.visibilityState !== 'visible') return;
    if (socket.readyState > 1) { tries ||= 1; open(); } else check();
  };
  document.addEventListener('visibilitychange', wake);
  state.live = {
    stop() {
      stopped = true;
      clearInterval(timer); clearTimeout(retry);
      document.removeEventListener('visibilitychange', wake);
      socket.close();
      state.live = null;
    },
  };
  open();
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
