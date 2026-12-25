const { db } = require('./db');
const push = require('./push');
const events = require('./events');

// What each person can choose to receive on their phone. The in-app activity
// feed always keeps the record; these only gate the push.
const NOTIF_CATEGORIES = {
  jobs: 'Job assignments and schedule changes',
  reminders: 'Reminder an hour before a job starts',
  chat: 'Chat messages',
  announcements: 'Company updates',
  documents: 'Documents to read and sign',
  texts: 'Text messages sent to the whole team',
  hours: 'Hours and time-off decisions',
  pay: 'Paystubs and direct deposit',
  admin: 'Admin alerts (responses, requests, signatures)',
};

function readPrefs(raw) {
  const prefs = Object.fromEntries(Object.keys(NOTIF_CATEGORIES).map((k) => [k, true]));
  if (raw) {
    try { Object.assign(prefs, JSON.parse(raw)); } catch { /* fall back to defaults */ }
  }
  return prefs;
}
const notifPrefs = async (userId) => readPrefs((await db.get('SELECT notif_prefs FROM users WHERE id = ?', userId))?.notif_prefs);

// Which of these people want this kind of alert on their phone.
async function wantPush(userIds, category) {
  return (await db.all('SELECT id, notif_prefs FROM users WHERE id = ANY(?::bigint[])', userIds))
    .filter((u) => readPrefs(u.notif_prefs)[category] !== false).map((u) => u.id);
}

async function notify(userIds, { title, body = '', url = '/', category = 'jobs' }) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  const rows = await db.all(`
    INSERT INTO notifications (user_id, title, body, url)
    SELECT u.id, ?::text, ?::text, ?::text FROM users u WHERE u.id = ANY(?::bigint[]) RETURNING id, user_id
  `, title, body, url, ids);
  for (const { id, user_id } of rows) events.sendTo(user_id, 'notification', { id, title, body, url });
  push.pushTo(await wantPush(ids, category), { title, body, url });
}

async function adminIds(except = null) {
  return (await db.all(`SELECT id FROM users WHERE role = 'admin'`)).map((r) => r.id).filter((id) => id !== except);
}

module.exports = { NOTIF_CATEGORIES, notifPrefs, wantPush, notify, adminIds };
