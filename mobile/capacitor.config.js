const { appUrl, appId, appName, local } = require('./settings');

/* The app opens the live site, so every website deploy reaches phones at once
   and there is one version of everything. www/ holds only the offline screen. */
module.exports = {
  appId,
  appName,
  webDir: 'www',
  backgroundColor: '#121318',
  server: { url: appUrl, cleartext: local, errorPath: 'offline.html' },
  ios: { contentInset: 'never' },
  plugins: { PushNotifications: { presentationOptions: ['badge', 'sound', 'alert'] } },
};
