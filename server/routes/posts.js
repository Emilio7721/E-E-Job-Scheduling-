const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { notify } = require('../lib/notify');
const events = require('../lib/events');

/* ------------------------------- updates feed ------------------------------- */

router.get('/api/posts', requireAuth, (req, res) => {
  const posts = db.prepare(`
    SELECT p.*, u.name AS user_name, u.color AS user_color,
           (SELECT COUNT(*) FROM post_likes WHERE post_id = p.id) AS likes,
           EXISTS(SELECT 1 FROM post_likes WHERE post_id = p.id AND user_id = ?) AS liked
    FROM posts p LEFT JOIN users u ON u.id = p.user_id
    ORDER BY p.id DESC LIMIT 100
  `).all(req.user.id);
  res.json({ posts });
});

router.post('/api/posts', requireAuth, requireAdmin, (req, res) => {
  const { title = '', body } = req.body || {};
  if (!body?.trim()) return res.status(400).json({ error: 'Post text is required' });
  const info = db.prepare('INSERT INTO posts (user_id, title, body) VALUES (?, ?, ?)')
    .run(req.user.id, String(title).trim().slice(0, 200), body.trim().slice(0, 5000));
  events.broadcast('posts', {});
  const members = db.prepare('SELECT id FROM users WHERE id != ?').all(req.user.id).map((r) => r.id);
  notify(members, {
    title: title.trim() ? `📢 ${title.trim()}` : '📢 Company update',
    body: body.trim().length > 120 ? body.trim().slice(0, 117) + '…' : body.trim(),
    url: '/#/updates',
    category: 'announcements',
  });
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});

router.delete('/api/posts/:id', requireAuth, requireAdmin, (req, res) => {
  db.prepare('DELETE FROM posts WHERE id = ?').run(Number(req.params.id));
  events.broadcast('posts', {});
  res.json({ ok: true });
});

router.post('/api/posts/:id/like', requireAuth, (req, res) => {
  const postId = Number(req.params.id);
  const post = db.prepare('SELECT id FROM posts WHERE id = ?').get(postId);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  const liked = db.prepare('SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?').get(postId, req.user.id);
  if (liked) db.prepare('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?').run(postId, req.user.id);
  else db.prepare('INSERT INTO post_likes (post_id, user_id) VALUES (?, ?)').run(postId, req.user.id);
  events.broadcast('posts', {});
  res.json({ liked: !liked });
});

module.exports = router;
