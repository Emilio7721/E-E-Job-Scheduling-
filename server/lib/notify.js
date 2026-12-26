const { db, tx } = require('./db');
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

function notifPrefs(userId) {
  const row = db.prepare('SELECT notif_prefs FROM users WHERE id = ?').get(userId);
  const prefs = Object.fromEntries(Object.keys(NOTIF_CATEGORIES).map((k) => [k, true]));
  if (row?.notif_prefs) {
    try { Object.assign(prefs, JSON.parse(row.notif_prefs)); } catch { /* fall back to defaults */ }
  }
  return prefs;
}

function wantsPush(userId, category) {
  if (!category) return true;
  return notifPrefs(userId)[category] !== false;
}

function notify(userIds, { title, body = '', url = '/', category = 'jobs' }) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  const insert = db.prepare('INSERT INTO notifications (user_id, title, body, url) VALUES (?, ?, ?, ?)');
  const rows = tx(() => ids.map((id) => Number(insert.run(id, title, body, url).lastInsertRowid)));
  ids.forEach((userId, i) => {
    events.sendTo(userId, 'notification', { id: rows[i], title, body, url });
    if (wantsPush(userId, category)) push.pushToUser(userId, { title, body, url }).catch(() => {});
  });
}

function adminIds(except = null) {
  return db.prepare(`SELECT id FROM users WHERE role = 'admin'`).all().map((r) => r.id).filter((id) => id !== except);
}

module.exports = { NOTIF_CATEGORIES, notifPrefs, wantsPush, notify, adminIds };
