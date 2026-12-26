import { pinPadHTML, bindPinPad } from '../core/pinpad.js';
import { bootstrap } from '../core/router.js';
import { kioskArmed } from '../core/session.js';
import { $app, state } from '../core/state.js';
import { esc, api } from '../core/util.js';

export function renderAuth() {
  if (kioskArmed()) return import('./kiosk.js').then((m) => m.renderKioskUnlock());
  const signup = state.authMode === 'signup';
  $app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card">
        <img class="auth-brand" src="/brand/logo.png" alt="E&amp;E Management — Event Services and More">
        ${signup ? `
        <p class="auth-sub">Enter your name and phone number — you'll get a PIN to sign in and clock in.</p>
        <form id="signup-form">
          <label>Full name</label><input name="name" required autocomplete="name" placeholder="Jane Doe">
          <label>Phone number</label><input name="phone" required autocomplete="tel" inputmode="tel" placeholder="(555) 123-4567">
          <div class="auth-error" id="auth-error"></div>
          <button class="btn" type="submit">Get my PIN</button>
        </form>
        <div class="auth-switch">Already have a PIN? <button id="auth-switch">Sign in</button></div>
        ` : `
        <p class="auth-sub">Enter your PIN to sign in</p>
        ${pinPadHTML()}
        <div class="auth-switch">New here? <button id="auth-switch">Sign up to get a PIN</button></div>
        `}
      </div>
    </div>`;
  document.getElementById('auth-switch').onclick = () => {
    state.authMode = signup ? 'signin' : 'signup';
    renderAuth();
  };
  if (signup) {
    document.getElementById('signup-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const { user, pin, payroll_match: match } = await api('/api/auth/register', {
          method: 'POST',
          body: { name: fd.get('name'), phone: fd.get('phone') },
        });
        state.me = user;
        if (match) showPayrollConfirm(match, pin, user);
        else showPinReveal(pin, user.role === 'admin');
      } catch (err) {
        document.getElementById('auth-error').textContent = err.message;
      }
    };
  } else {
    bindPinPad(document.querySelector('.auth-card'), async (pin) => {
      const { user } = await api('/api/auth/login', { method: 'POST', body: { pin } });
      state.me = user;
      await bootstrap();
    });
  }
}

// Payroll already lists someone with this name — make the new account confirm
// it before their Paychex Worker ID is attached.
function showPayrollConfirm(match, pin, user) {
  $app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card" style="text-align:center">
        <img class="auth-brand" src="/brand/logo.png" alt="E&amp;E Management">
        <div style="font-size:40px;margin:6px 0 2px">🧾</div>
        <h3>Is this you?</h3>
        <p class="auth-sub">Our payroll records list an employee as</p>
        <div class="payroll-name">${esc(match.display_name)}</div>
        <p class="auth-sub">Confirm only if that is you, so your hours reach the right payroll record.</p>
        <button class="btn" id="payroll-yes">Yes, that's me</button>
        <button class="btn secondary" id="payroll-no" style="margin-top:10px">No, that's someone else</button>
      </div>
    </div>`;
  const finish = async (confirm) => {
    try { await api('/api/me/payroll-match', { method: 'POST', body: { confirm } }); }
    catch { /* the admin can always set the Worker ID by hand */ }
    showPinReveal(pin, user.role === 'admin');
  };
  document.getElementById('payroll-yes').onclick = () => finish(true);
  document.getElementById('payroll-no').onclick = () => finish(false);
}

function showPinReveal(pin, isAdmin) {
  $app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card" style="text-align:center">
        <img class="auth-brand" src="/brand/logo.png" alt="E&amp;E Management">
        <h3 style="margin-top:4px">Welcome${isAdmin ? ', admin' : ''}! Here's your PIN</h3>
        <div class="pin-reveal">${esc(pin)}</div>
        <p class="auth-sub">This is how you sign in and clock in${isAdmin ? '' : ' at the kiosk'}.<br>Memorize it — it's always available in Settings.</p>
        <button class="btn" id="pin-done">I saved my PIN — continue</button>
      </div>
    </div>`;
  document.getElementById('pin-done').onclick = () => bootstrap();
}
