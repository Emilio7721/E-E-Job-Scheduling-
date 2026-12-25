import { startOfWeek, dateKey } from './util.js';

export const $app = document.getElementById('app');

export const state = {
  me: null,
  vapidPublicKey: null,
  users: [],
  venues: [],
  roles: [],
  positions: [],
  attire: [],
  settings: {},
  channels: [],
  notifications: [],
  authMode: 'login',
  kbQuery: '',
  clWeek: null,      // Monday of the checklist week being reviewed
  clSubsWeek: null,  // same, inside one checklist's own week view
  weekStart: startOfWeek(new Date()),
  selectedDay: dateKey(new Date()),
  scheduleFilter: 'all', // 'all' | 'mine'
  shifts: [],
  chatChannel: null,
  chatMessages: [],
  live: null, // the open connection for live updates
  installPrompt: null, // Android's one-tap install, while it is on offer
  nativePush: {},
};
