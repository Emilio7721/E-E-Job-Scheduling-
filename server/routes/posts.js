const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { notify } = require('../lib/notify');
const events = require('../lib/events');

/* ------------------------------- updates feed ------------------------------- */

router.get('/api/posts', requireAuth, async (req, res) => {
  const posts = await db.all(`
    SELECT p.*, u.name AS user_name, u.color AS user_color,
           (SELECT COUNT(*) FROM post_likes WHERE post_id = p.id) AS likes,
           EXISTS(SELECT 1 FROM post_likes WHERE post_id = p.id AND user_id = ?)::int AS liked
    FROM posts p LEFT JOIN users u ON u.id = p.user_id
    ORDER BY p.id DESC LIMIT 100
  `, req.user.id);
  res.json({ posts });
});

router.post('/api/posts', requireAuth, requireAdmin, async (req, res) => {
  const { title = '', body } = req.body || {};
  if (!body?.trim()) return res.status(400).json({ error: 'Post text is required' });
  const newId = await db.insert('INSERT INTO posts (user_id, title, body) VALUES (?, ?, ?)', req.user.id, String(title).trim().slice(0, 200), body.trim().slice(0, 5000));
  events.broadcast('posts', {});
  const members = (await db.all('SELECT id FROM users WHERE id != ?', req.user.id)).map((r) => r.id);
  await notify(members, {
    title: title.trim() ? `📢 ${title.trim()}` : '📢 Company update',
    body: body.trim().length > 120 ? body.trim().slice(0, 117) + '…' : body.trim(),
    url: '/#/updates',
    category: 'announcements',
  });
  res.json({ ok: true, id: newId });
});

router.delete('/api/posts/:id', requireAuth, requireAdmin, async (req, res) => {
  await db.run('DELETE FROM posts WHERE id = ?', Number(req.params.id));
  events.broadcast('posts', {});
  res.json({ ok: true });
});

router.post('/api/posts/:id/like', requireAuth, async (req, res) => {
  const postId = Number(req.params.id);
  const post = await db.get('SELECT id FROM posts WHERE id = ?', postId);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  const liked = await db.get('SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?', postId, req.user.id);
  if (liked) await db.run('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?', postId, req.user.id);
  else await db.run('INSERT INTO post_likes (post_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', postId, req.user.id);
  events.broadcast('posts', {});
  res.json({ liked: !liked });
});

module.exports = router;
