import { isNative, enableNativePush } from './native.js';
import { pushPermission, pushEnabled, isStandalone, isIOS, isMobile, urlBase64ToUint8Array, enablePush } from './push.js';
import { kioskArmed } from './session.js';
import { state } from './state.js';
import { toast, openModal, closeModal } from './ui.js';
import { api } from './util.js';

/* ------------------------------- onboarding -------------------------------- */

function tutorialSteps(steps) {
  return `<div class="tut-steps">${steps.map((s, i) => `
    <div class="tut-step"><span class="tut-num">${i + 1}</span><span>${s}</span></div>`).join('')}
  </div>`;
}

export function showInstallModal(onClose) {
  const modal = openModal(`
    <img src="/brand/logo.png" alt="E&amp;E Management" style="display:block;max-width:170px;margin:0 auto 8px">
    <h3 style="text-align:center">Get the app on your phone</h3>
    <p class="sub" style="text-align:center">Add E&amp;E to your home screen for the full app experience — including notifications when the app is closed.</p>
    <div class="tut-tabs">
      <button class="pill" data-plat="ios" style="flex:1">🍎 iPhone</button>
      <button class="pill" data-plat="android" style="flex:1">🤖 Android</button>
    </div>
    <div id="tut-body"></div>
    <div class="actions"><button class="btn secondary" id="tut-close">Got it</button></div>
  `);

  let plat = isIOS() ? 'ios' : 'android';
  const bodies = {
    ios: tutorialSteps([
      'Open this website in <b>Safari</b>.',
      'Tap the <b>Share</b> button <span class="tut-icon">⬆️</span> (the square with an arrow, at the bottom).',
      'Scroll down and tap <b>“Add to Home Screen”</b>, then <b>Add</b>.',
      'Open <b>E&amp;E</b> from your home screen and turn on notifications when asked.',
    ]) + `<p class="hint">iPhones only allow notifications for apps installed on the home screen — that's why this step matters.</p>`,
    android: (state.installPrompt
      ? `<button class="btn" id="tut-install-now" style="margin-top:14px">⬇️ Install now</button>
         <p class="hint" style="text-align:center">One tap — Chrome installs it straight to your home screen.</p>`
      : tutorialSteps([
          'Open this website in <b>Chrome</b>.',
          'Tap the <b>⋮ menu</b> (top right corner).',
          'Tap <b>“Add to Home screen”</b> or <b>“Install app”</b>, then confirm.',
          'Open <b>E&amp;E</b> from your home screen and turn on notifications when asked.',
        ])),
  };

  function draw() {
    modal.querySelectorAll('[data-plat]').forEach((b) => b.classList.toggle('active', b.dataset.plat === plat));
    modal.querySelector('#tut-body').innerHTML = bodies[plat];
    const installBtn = modal.querySelector('#tut-install-now');
    if (installBtn) installBtn.onclick = async () => {
      state.installPrompt.prompt();
      const { outcome } = await state.installPrompt.userChoice;
      state.installPrompt = null;
      if (outcome === 'accepted') { closeModal(); toast('Installed! Open E&E from your home screen 🎉'); }
      else draw();
    };
  }
  draw();
  modal.querySelectorAll('[data-plat]').forEach((b) => { b.onclick = () => { plat = b.dataset.plat; draw(); }; });
  modal.querySelector('#tut-close').onclick = () => { closeModal(); if (onClose) onClose(); };
}

function showNotifPrompt() {
  const modal = openModal(`
    <div style="text-align:center;font-size:46px;margin-bottom:4px">🔔</div>
    <h3 style="text-align:center">Turn on notifications</h3>
    <p class="sub" style="text-align:center">Get new jobs, schedule changes and team messages on this device — even when the app is closed.</p>
    <div class="actions">
      <button class="btn secondary" id="notif-later">Not now</button>
      <button class="btn" id="notif-enable">Turn on</button>
    </div>
  `);
  modal.querySelector('#notif-later').onclick = () => {
    localStorage.setItem('ee-notif-dismissed', String(Date.now()));
    closeModal();
  };
  modal.querySelector('#notif-enable').onclick = async () => {
    closeModal();
    try { await enablePush(); } catch (err) { toast(err.message); }
  };
}

async function queueNotifPrompt() {
  if (await pushPermission() !== 'default') return;
  const dismissed = Number(localStorage.getItem('ee-notif-dismissed') || 0);
  if (Date.now() - dismissed < 3 * 24 * 3600 * 1000) return; // re-ask after 3 days
  showNotifPrompt();
}

export async function maybeShowOnboarding() {
  if (kioskArmed()) return; // a kiosk device gets no personal onboarding
  // Permission already granted: re-register this device on every launch. A push
  // endpoint is unique per device, so if anyone else signed in here the endpoint
  // now points at their account — re-posting it rebinds it to whoever is signed
  // in, which is why assignments could silently stop arriving.
  if (await pushPermission() === 'granted') {
    if (isNative()) {
      if (await pushEnabled()) await enableNativePush().catch(() => {});
      return;
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription())
        || await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey),
        });
      await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
    } catch {}
    return;
  }
  // Never pull a form out from under someone who already started on it; the
  // tip comes back next time.
  if (document.querySelector('.modal-backdrop')) return;
  // Browser tab on a phone: teach the home-screen install first.
  if (!isStandalone() && isMobile() && !localStorage.getItem('ee-install-seen')) {
    localStorage.setItem('ee-install-seen', '1');
    showInstallModal(queueNotifPrompt);
    return;
  }
  queueNotifPrompt();
}
