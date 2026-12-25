import { state } from './state.js';
import { api } from './util.js';

/* The App Store / Play Store build is this same website inside a native shell
   (see mobile/). The shell adds `window.Capacitor`; everything that differs
   from a browser goes through this file. */

export const isNative = () => !!window.Capacitor?.isNativePlatform?.();
const platform = () => window.Capacitor.getPlatform(); // 'ios' | 'android'

const TOKEN_KEY = 'ee-device-token';
let listening = null;

// Returned inside an object on purpose: a Capacitor plugin answers to every
// method name, `then` included, so awaiting one directly never finishes.
async function plugin() {
  const { PushNotifications } = await import('@capacitor/push-notifications');
  listening ||= Promise.all([
    PushNotifications.addListener('registration', ({ value }) => {
      localStorage.setItem(TOKEN_KEY, value);
      api('/api/push/device', { method: 'POST', body: { token: value, platform: platform() } }).catch(() => {});
    }),
    PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
      const url = notification.data?.url || '';
      if (url.startsWith('/#/')) location.hash = url.slice(1);
    }),
  ]);
  await listening;
  return { push: PushNotifications };
}

// Only offered once the server holds the Apple / Google credentials: without
// them there is nothing to register with (and Android would crash trying).
export const nativePushReady = () => isNative() && !!state.nativePush?.[platform()];

export async function enableNativePush() {
  const { push } = await plugin();
  const { receive } = await push.requestPermissions();
  if (receive !== 'granted') return false;
  await push.register();
  return true;
}

export async function disableNativePush() {
  const { push } = await plugin();
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) await api('/api/push/device', { method: 'DELETE', body: { token } }).catch(() => {});
  localStorage.removeItem(TOKEN_KEY);
  await push.unregister();
}

export async function nativePushState() {
  const { push } = await plugin();
  const { receive } = await push.checkPermissions();
  return { permission: receive, enabled: receive === 'granted' && !!localStorage.getItem(TOKEN_KEY) };
}

// A native app has no downloads folder or browser tabs: hand the file to the
// phone's share sheet, where it can be opened, saved, printed or sent.
export async function shareFile(blob, filename) {
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',').pop());
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  const { uri } = await Filesystem.writeFile({ path: filename, data, directory: Directory.Cache });
  try { await Share.share({ title: filename, files: [uri] }); }
  catch (err) { if (!/cancel/i.test(err.message)) throw err; }
}
