/* What the apps are built from: app.config.json, or APP_URL in the environment. */
const config = require('./app.config.json');

const appUrl = String(process.env.APP_URL || config.appUrl || '').trim().replace(/\/+$/, '');
// http is allowed only for a computer on the desk; the stores and the camera,
// location and sign-in cookie all need https.
const local = /^http:\/\/(localhost|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(appUrl);
if (!/^https:\/\/[^/\s]+$/.test(appUrl) && !local) {
  console.error('\nSet "appUrl" in mobile/app.config.json to your live site first, like https://your-app.up.railway.app\n');
  process.exit(1);
}
module.exports = { ...config, appUrl, local };
