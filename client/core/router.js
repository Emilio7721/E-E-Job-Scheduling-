import { state, $app } from './state.js';
import { api } from './util.js';
import { toast, applyTheme, themePref } from './ui.js';
import { kioskArmed } from './session.js';
import { connectEvents } from './realtime.js';
import { loadShifts } from './shifts.js';

/* Every screen is its own file, fetched the first time it is opened (the
   service worker keeps it after that). The schedule ships with the app because
   that is where it opens. */
const VIEWS = {
  schedule: () => import('../views/schedule.js').then((m) => m.renderSchedule),
  chat: () => import('../views/chat.js').then((m) => (arg) => (arg ? m.renderChat(arg) : m.renderChatList())),
  clock: () => import('../views/clock.js').then((m) => m.renderClock),
  kiosk: () => import('../views/kiosk.js').then((m) => m.renderKiosk),
  hours: () => import('../views/hours.js').then((m) => m.renderHours),
  roles: () => import('../views/roles.js').then((m) => m.renderRoles),
  positions: () => import('../views/positions.js').then((m) => m.renderPositions),
  timesheets: () => import('../views/timesheets.js').then((m) => m.renderTimesheets),
  payroll: () => import('../views/payroll.js').then((m) => (arg) => (arg ? m.renderRun(Number(arg)) : m.renderPayroll())),
  pay: () => import('../views/pay.js').then((m) => m.renderPay),
  tips: () => import('../views/tips.js').then((m) => m.renderTips),
  forms: () => import('../views/forms.js').then((m) => m.renderForms),
  availability: () => import('../views/availability.js').then((m) => m.renderAvailability),
  attire: () => import('../views/attire.js').then((m) => m.renderAttire),
  signed: () => import('../views/signed.js').then((m) => m.renderSignedDocs),
  checklists: () => import('../views/checklists.js').then((m) => m.renderChecklists),
  'checklist-subs': () => import('../views/checklists.js').then((m) => (arg) => m.renderChecklistSubmissions(Number(arg))),
  knowledge: () => import('../views/knowledge.js').then((m) => m.renderKnowledge),
  place: () => import('../views/placer.js').then((m) => (arg) => m.renderFieldPlacer(Number(arg))),
  updates: () => import('../views/updates.js').then((m) => m.renderUpdates),
  texts: () => import('../views/texts.js').then((m) => m.renderTexts),
  more: () => import('../views/more.js').then((m) => m.renderMore),
  venues: () => import('../views/venues.js').then((m) => m.renderVenues),
  team: () => import('../views/team.js').then((m) => m.renderTeam),
  notifications: () => import('../views/notifications.js').then((m) => m.renderNotifications),
  settings: () => import('../views/settings.js').then((m) => m.renderSettings),
};
const NEEDS_ARG = new Set(['checklist-subs', 'place']);

export function route() {
  const hash = location.hash || '#/schedule';
  const [, view, arg] = hash.split('/');
  return { view: view || 'schedule', arg };
}

export const renderAuth = () => import('../views/auth.js').then((m) => m.renderAuth());

let latest = 0;
export async function render() {
  const turn = ++latest;
  clearInterval(state.timer);
  try {
    // A device armed as a kiosk shows only the kiosk, whatever the URL says.
    if (!state.me) return await renderAuth();
    const { view, arg } = kioskArmed() ? { view: 'kiosk' } : route();
    if (!VIEWS[view] || (NEEDS_ARG.has(view) && !arg)) { location.hash = '#/schedule'; return; }
    const draw = await VIEWS[view]();
    if (turn !== latest) return; // tapped on to another screen while this one loaded
    await draw(arg);
  } catch (err) {
    if (await recoverFromUpdate(err)) return;
    console.error(err);
    toast(err.message);
  }
}

// After a deploy, a tab opened before it may ask for a screen file that no
// longer exists. Reloading once picks up the new version.
async function recoverFromUpdate(err) {
  if (!/import|module/i.test(err.message) || !navigator.onLine) return false;
  if (Date.now() - Number(sessionStorage.getItem('ee-reloaded') || 0) < 60000) return false;
  sessionStorage.setItem('ee-reloaded', String(Date.now()));
  location.reload();
  return true;
}

export async function bootstrap() {
  const { user, ...rest } = await api('/api/bootstrap');
  if (!user) { state.me = null; return renderAuth(); }
  Object.assign(state, rest, { me: user });
  connectEvents();
  await loadShifts();
  if (!location.hash) history.replaceState(null, '', '#/schedule');
  render();
  setTimeout(() => import('./onboarding.js').then((m) => m.maybeShowOnboarding()), 600);
}

export function start() {
  window.addEventListener('hashchange', () => render());
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(themePref()));
  // Android Chrome fires this when the app is installable; stashing it lets us
  // show a real one-tap "Install now" button inside the tutorial.
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); state.installPrompt = e; });
  bootstrap().catch((err) => {
    // Offline, or the server is restarting: say so and keep trying, rather
    // than showing a sign-in screen to someone who is already signed in.
    $app.innerHTML = `<div class="empty" style="margin:auto"><div class="big">📡</div>Can't reach the server.<br>
      <span class="sub"></span><br><button class="btn" style="margin-top:14px">Try again</button></div>`;
    $app.querySelector('.sub').textContent = err.message;
    $app.querySelector('button').onclick = () => location.reload();
    window.addEventListener('online', () => location.reload(), { once: true });
  });
}
