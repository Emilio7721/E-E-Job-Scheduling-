const router = require('express').Router();
const { db, tx } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { wantPush } = require('../lib/notify');
const push = require('../lib/push');
const { listChannels, channelSummary } = require('../lib/queries');
const events = require('../lib/events');

/* ---------------------------------- chat ----------------------------------- */

const addMembers = (channelId, ids) => db.insertMany('channel_members', ['channel_id', 'user_id'], ids.map((id) => [channelId, id]), 'ON CONFLICT DO NOTHING');

router.get('/api/channels', requireAuth, async (req, res) => {
  res.json({ channels: await listChannels(req.user.id) });
});

router.post('/api/channels', requireAuth, requireAdmin, async (req, res) => {
  const { name, member_ids = [] } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Channel name is required' });
  const newId = await db.insert(`INSERT INTO channels (name, kind) VALUES (?, 'group')`, name.trim());
  const channelId = newId;
  await addMembers(channelId, [req.user.id, ...member_ids]);
  events.sendToMany([req.user.id, ...member_ids], 'channels', {});
  res.json({ channel: await channelSummary(channelId, req.user.id) });
});

// Open (or create) a DM with another user.
router.post('/api/channels/dm', requireAuth, async (req, res) => {
  const otherId = Number(req.body?.user_id);
  const other = await db.get('SELECT id, name FROM users WHERE id = ?', otherId);
  if (!other || other.id === req.user.id) return res.status(400).json({ error: 'Invalid user' });
  const dmKey = [req.user.id, other.id].sort((a, b) => a - b).join(':');
  let channel = await db.get('SELECT id FROM channels WHERE dm_key = ?', dmKey);
  if (!channel) {
    channel = await tx(async () => {
      await db.run(`INSERT INTO channels (name, kind, dm_key) VALUES ('', 'dm', ?) ON CONFLICT DO NOTHING`, dmKey);
      const made = await db.get('SELECT id FROM channels WHERE dm_key = ?', dmKey);
      await addMembers(made.id, [req.user.id, other.id]);
      return made;
    });
  }
  res.json({ channel: await channelSummary(channel.id, req.user.id) });
});

async function requireMembership(req, res, next) {
  const channelId = Number(req.params.id);
  const member = await db.get('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?', channelId, req.user.id);
  if (!member) return res.status(403).json({ error: 'Not a member of this channel' });
  req.channelId = channelId;
  next();
}

router.get('/api/channels/:id/messages', requireAuth, requireMembership, async (req, res) => {
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const messages = (await db.all(`
    SELECT m.id, m.body, m.created_at, m.user_id, u.name AS user_name, u.color AS user_color
    FROM messages m LEFT JOIN users u ON u.id = m.user_id
    WHERE m.channel_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT 50
  `, req.channelId, before)).reverse();
  await db.run(`UPDATE channel_members SET last_read_at = utc_now() WHERE channel_id = ? AND user_id = ?`, req.channelId, req.user.id);
  res.json({ messages });
});

router.post('/api/channels/:id/messages', requireAuth, requireMembership, async (req, res) => {
  const body = (req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'Message cannot be empty' });
  if (body.length > 4000) return res.status(400).json({ error: 'Message too long' });
  const newId = await db.insert('INSERT INTO messages (channel_id, user_id, body) VALUES (?, ?, ?)', req.channelId, req.user.id, body);
  await db.run(`UPDATE channel_members SET last_read_at = utc_now() WHERE channel_id = ? AND user_id = ?`, req.channelId, req.user.id);

  const message = await db.get(`
    SELECT m.id, m.body, m.created_at, m.user_id, u.name AS user_name, u.color AS user_color
    FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?
  `, newId);

  const channel = await db.get('SELECT * FROM channels WHERE id = ?', req.channelId);
  const members = (await db.all('SELECT user_id FROM channel_members WHERE channel_id = ?', req.channelId)).map((r) => r.user_id);
  events.sendToMany(members, 'message', { channel_id: req.channelId, message });

  // Push-notify everyone except the sender; people with the app open also get
  // the live update, but the phone banner is the point when the app is closed.
  const pushTitle = channel.kind === 'dm' ? req.user.name : `${req.user.name} in ${channel.name}`;
  push.pushTo(await wantPush(members.filter((id) => id !== req.user.id), 'chat'), {
    title: pushTitle,
    body: body.length > 120 ? body.slice(0, 117) + '…' : body,
    url: `/#/chat/${req.channelId}`,
    tag: `chat-${req.channelId}`,
  });
  res.json({ message });
});

module.exports = router;
