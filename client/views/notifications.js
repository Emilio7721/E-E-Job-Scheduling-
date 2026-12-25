import { enablePush, disablePush, pushEnabled } from '../core/push.js';
import { render } from '../core/router.js';
import { shell } from '../core/shell.js';
import { toast } from '../core/ui.js';
import { esc, api } from '../core/util.js';

/* ------------------------------ notifications ------------------------------ */

export async function renderNotifications() {
  const { categories, prefs } = await api('/api/me/notification-prefs');
  const enabled = await pushEnabled();

  shell('Notifications', `
    <div class="card">
      <div class="settings-row">
        <div>
          <div style="font-weight:700">Push notifications</div>
          <div class="sub">${enabled ? 'On for this device' : 'Off — turn on to receive any of these'}</div>
        </div>
        <button class="btn small ${enabled ? 'secondary' : ''}" id="pref-push-toggle">${enabled ? 'Disable' : 'Enable'}</button>
      </div>
    </div>

    <div class="section-title">Send me a push for</div>
    ${Object.entries(categories).map(([key, label]) => `
      <div class="card settings-row">
        <div class="grow">${esc(label)}</div>
        <button class="toggle ${prefs[key] ? 'on' : ''}" data-pref="${key}" role="switch" aria-checked="${!!prefs[key]}">
          <span class="knob"></span>
        </button>
      </div>`).join('')}
    <p class="hint">Turning one off only stops the phone alert — it still appears under Updates → My activity.</p>
  `, { back: () => { location.hash = '#/more'; } });

  document.getElementById('pref-push-toggle').onclick = async () => {
    try { enabled ? await disablePush() : await enablePush(); } catch (err) { toast(err.message); }
    render();
  };
  document.querySelectorAll('[data-pref]').forEach((b) => {
    b.onclick = async () => {
      const key = b.dataset.pref;
      const next = !b.classList.contains('on');
      b.classList.toggle('on', next);
      b.setAttribute('aria-checked', String(next));
      try { await api('/api/me/notification-prefs', { method: 'PUT', body: { prefs: { [key]: next } } }); }
      catch (err) { toast(err.message); b.classList.toggle('on', !next); }
    };
  });
}
