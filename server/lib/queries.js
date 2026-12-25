const { db } = require('./db');
const push = require('./push');

/* The lists every screen leans on. Each has its own endpoint, and
   /api/bootstrap sends them all at once so opening the app is one round trip. */

async function listUsers(viewer) {
  if (viewer.role !== 'admin') {
    return db.all('SELECT id, name, email, phone, role, position_id, color FROM users ORDER BY name');
  }
  const devices = await push.deviceCounts();
  return (await db.all('SELECT id, name, email, phone, role, position_id, color, pin, worker_id FROM users ORDER BY name'))
    .map((u) => ({ ...u, devices: devices.get(u.id) || 0 }));
}

const listVenues = async () => db.all('SELECT * FROM venues WHERE archived = 0 ORDER BY name');
const listRoles = async () => db.all('SELECT * FROM roles WHERE archived = 0 ORDER BY name');
const listPositions = async () => db.all('SELECT * FROM positions WHERE archived = 0 ORDER BY name');
const listAttire = async () => db.all('SELECT id, name, description, color, (photo_path IS NOT NULL)::int AS has_photo FROM attire WHERE archived = 0 ORDER BY name');
const listNotifications = async (userId) => db.all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50', userId);

// One row per channel this person is in — last message, unread count and, for a
// DM, the other person's name — in a single query however many channels exist.
const CHANNELS_QUERY = `
  SELECT c.id, c.kind,
         CASE WHEN c.kind = 'dm' THEN COALESCE((
           SELECT u.name FROM channel_members o JOIN users u ON u.id = o.user_id
           WHERE o.channel_id = c.id AND o.user_id != cm.user_id
         ), 'Direct message') ELSE c.name END AS name,
         (SELECT COUNT(*) FROM messages x
          WHERE x.channel_id = c.id AND x.created_at > cm.last_read_at AND x.user_id != cm.user_id) AS unread,
         m.body, m.created_at, mu.name AS user_name, m.id AS message_id
  FROM channel_members cm
  JOIN channels c ON c.id = cm.channel_id
  LEFT JOIN messages m ON m.id = (SELECT MAX(id) FROM messages WHERE channel_id = c.id)
  LEFT JOIN users mu ON mu.id = m.user_id
  WHERE cm.user_id = ?`;

function shapeChannel({ body, created_at, user_name, message_id, ...channel }) {
  return { ...channel, last_message: message_id ? { body, created_at, user_name } : null };
}

async function channelSummary(channelId, userId) {
  return shapeChannel(await db.get(`${CHANNELS_QUERY} AND c.id = ?`, userId, channelId));
}

async function listChannels(userId) {
  return (await db.all(`${CHANNELS_QUERY} ORDER BY COALESCE(m.created_at, '') DESC`, userId)).map(shapeChannel);
}

module.exports = {
  listUsers, listVenues, listRoles, listPositions, listAttire, listNotifications, listChannels, channelSummary,
};
