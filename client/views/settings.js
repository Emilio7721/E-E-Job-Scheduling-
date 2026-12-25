import { pushPermission, isStandalone, enablePush, disablePush, pushEnabled } from '../core/push.js';
import { contactOf } from '../core/session.js';
import { signOut, shell } from '../core/shell.js';
import { state } from '../core/state.js';
import { themePref, applyTheme, toast } from '../core/ui.js';
import { esc, initials, api } from '../core/util.js';

/* -------------------------------- settings --------------------------------- */

export async function renderSettings() {
  const enabled = await pushEnabled();
  const permission = await pushPermission();
  const standalone = isStandalone();
  shell('Settings', `
    <div class="card row">
      <span class="avatar lg" style="background:${esc(state.me.color)}">${esc(initials(state.me.name))}</span>
      <span class="grow">
        <div style="font-weight:700">${esc(state.me.name)}</div>
        <div class="sub">${esc(contactOf(state.me))}</div>
      </span>
      <span class="role-tag">${state.me.role}</span>
    </div>

    <div class="section-title">Clock-in PIN</div>
    <div class="card row">
      <span class="grow">
        <div style="font-weight:700">My PIN</div>
        <div class="sub">You sign in and clock in with it — keep it private.</div>
      </span>
      <span class="pin-value">${esc(state.me.pin || '—')}</span>
    </div>

    <div class="section-title">Appearance</div>
    <div class="card">
      <div style="display:flex;gap:8px">
        ${['system', 'light', 'dark'].map((t) => `
          <button class="pill ${themePref() === t ? 'active' : ''}" data-theme-opt="${t}" style="flex:1">
            ${{ system: '📱 Auto', light: '☀️ Light', dark: '🌙 Dark' }[t]}
          </button>`).join('')}
      </div>
      <p class="hint">Auto follows your phone's light/dark setting.</p>
    </div>

    <div class="section-title">Phone notifications</div>
    <div class="card">
      <div class="settings-row">
        <div>
          <div style="font-weight:700">Push notifications</div>
          <div class="sub">${enabled ? 'Enabled on this device' : 'Get job and chat alerts on this device'}</div>
        </div>
        <button class="btn small ${enabled ? 'secondary' : ''}" id="push-toggle">${enabled ? 'Disable' : 'Enable'}</button>
      </div>
      ${enabled ? `<div class="settings-row" style="margin-top:10px">
        <div class="sub">Send a test notification</div>
        <button class="btn small secondary" id="push-test">Test</button>
      </div>` : ''}
      ${permission === 'denied' ? `<p class="hint">⚠️ Notifications are blocked for this app in your device settings. Allow them there, then come back and tap Enable.</p>` : ''}
      ${!standalone ? `<button class="btn secondary" id="show-install-help" style="margin-top:12px">📲 How to install on your phone</button>` : ''}
      <button class="btn secondary" id="goto-notif-prefs" style="margin-top:8px">Choose which notifications you get</button>
    </div>

    ${state.me.role === 'admin' ? `
      <div class="section-title">Text messaging</div>
      <div class="card">
        <div class="sub">The number team texts are sent from, and what the carrier charges per 160-character segment.</div>
        <label>Sending number</label>
        <input id="sms-from" value="${esc(state.settings.sms_from_number || '')}" placeholder="+1 209 555 0143">
        <label>Price per segment (USD)</label>
        <input id="sms-price" type="number" step="0.0001" min="0" value="${esc(state.settings.sms_price || '')}">
        <p class="hint">Leave the number blank to use the <b>TWILIO_FROM_NUMBER</b> the server was started with. The account SID and auth token stay in the server's environment, never in the app.</p>
        <button class="btn secondary" id="sms-save" style="margin-top:12px">Save texting settings</button>
      </div>` : ''}

    <div class="section-title">Account</div>
    <div class="card">
      <button class="btn danger" id="logout">Sign out</button>
    </div>
  `, { back: () => { location.hash = '#/more'; } });

  const smsSave = document.getElementById('sms-save');
  if (smsSave) smsSave.onclick = async () => {
    try {
      const { settings } = await api('/api/settings', {
        method: 'PUT',
        body: {
          sms_from_number: document.getElementById('sms-from').value,
          sms_price: document.getElementById('sms-price').value,
        },
      });
      state.settings = settings;
      toast('Texting settings saved');
    } catch (err) { toast(err.message); }
  };
  document.querySelectorAll('[data-theme-opt]').forEach((b) => {
    b.onclick = () => { applyTheme(b.dataset.themeOpt); renderSettings(); };
  });
  document.getElementById('push-toggle').onclick = async () => {
    try { enabled ? await disablePush() : await enablePush(); } catch (err) { toast(err.message); }
    renderSettings();
  };
  const test = document.getElementById('push-test');
  if (test) test.onclick = () => api('/api/push/test', { method: 'POST' }).then(() => toast('Test sent — check your notifications'));
  const installHelp = document.getElementById('show-install-help');
  if (installHelp) installHelp.onclick = () => import('../core/onboarding.js').then((m) => m.showInstallModal());
  document.getElementById('goto-notif-prefs').onclick = () => { location.hash = '#/notifications'; };
  document.getElementById('logout').onclick = signOut;
}
