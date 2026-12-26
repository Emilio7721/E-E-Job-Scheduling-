import { isNative, nativePushReady, enableNativePush, disableNativePush, nativePushState } from './native.js';
import { state } from './state.js';
import { toast } from './ui.js';
import { api } from './util.js';

/* ----------------------------- push notifications ------------------------ */

// Inside the native app, alerts come from Apple / Google rather than the browser.
function pushSupported() {
  if (isNative()) return nativePushReady();
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function isStandalone() {
  return isNative() || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

export function isIOS() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent);
}

export function isMobile() {
  return isIOS() || /Android/.test(navigator.userAgent);
}

export function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export async function enablePush() {
  if (!pushSupported()) {
    const isIOS = /iPhone|iPad/.test(navigator.userAgent);
    toast(isNative() ? 'App notifications have not been set up on the server yet.' : isIOS
      ? 'On iPhone: tap Share → “Add to Home Screen”, then open the app from your home screen and try again.'
      : 'Push is not supported in this browser.');
    return false;
  }
  if (isNative()) {
    const ok = await enableNativePush();
    toast(ok ? 'Notifications enabled on this device ✅' : 'Notification permission was denied');
    return ok;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('Notification permission was denied'); return false; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey),
  });
  await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
  toast('Notifications enabled on this device ✅');
  return true;
}

export async function disablePush() {
  if (isNative()) {
    await disableNativePush();
    toast('Notifications disabled on this device');
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe();
  }
  toast('Notifications disabled on this device');
}

export async function pushEnabled() {
  if (!pushSupported()) return false;
  if (isNative()) return (await nativePushState()).enabled;
  if (Notification.permission !== 'granted') return false;
  const reg = await navigator.serviceWorker.ready;
  return !!(await reg.pushManager.getSubscription());
}

// 'granted', 'denied', 'default' (not asked yet) or 'unsupported'.
export async function pushPermission() {
  if (!pushSupported()) return 'unsupported';
  if (!isNative()) return Notification.permission;
  const { permission } = await nativePushState();
  return permission.startsWith('prompt') ? 'default' : permission;
}
