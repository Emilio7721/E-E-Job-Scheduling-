const router = require('express').Router();
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { cleanPositionIds } = require('../lib/positions');
const events = require('../lib/events');

/* ------------------------------ knowledge base ------------------------------ */
/* The standing rules. An article with no positions is readable by everyone;
   otherwise only the positions listed — admins always see everything. */

function shapeArticle(row) {
  return { ...row, positions: JSON.parse(row.positions || '[]') };
}

function canReadArticle(user, article) {
  if (user.role === 'admin') return true;
  if (!article.published) return false;
  if (!article.positions.length) return true;
  return !!user.position_id && article.positions.includes(user.position_id);
}

const ARTICLE_QUERY = `
  SELECT a.*, u.name AS updated_by_name
  FROM knowledge_articles a
  LEFT JOIN users u ON u.id = a.updated_by
  WHERE a.archived = 0
  ORDER BY a.folder, a.title`;

router.get('/api/knowledge', requireAuth, async (req, res) => {
  const articles = (await db.all(ARTICLE_QUERY)).map(shapeArticle).filter((a) => canReadArticle(req.user, a));
  res.json({ articles });
});

router.post('/api/knowledge', requireAuth, requireAdmin, async (req, res) => {
  const { title, folder = '', body = '', positions = [], published = true } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Give the article a title' });
  const newId = await db.insert('INSERT INTO knowledge_articles (folder, title, body, positions, published, updated_by) VALUES (?, ?, ?, ?, ?, ?)', String(folder).trim().slice(0, 80), title.trim(), String(body).slice(0, 60_000),
    JSON.stringify(await cleanPositionIds(positions)), published ? 1 : 0, req.user.id
  );
  events.broadcast('knowledge', {});
  res.json({ article: shapeArticle(await db.get('SELECT * FROM knowledge_articles WHERE id = ?', newId)) });
});

router.patch('/api/knowledge/:id', requireAuth, requireAdmin, async (req, res) => {
  const article = await db.get('SELECT * FROM knowledge_articles WHERE id = ? AND archived = 0', Number(req.params.id));
  if (!article) return res.status(404).json({ error: 'Article not found' });
  const { title = article.title, folder, body, positions, published } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Give the article a title' });
  await db.run(`
    UPDATE knowledge_articles
    SET folder = ?, title = ?, body = ?, positions = ?, published = ?, updated_by = ?, updated_at = utc_now()
    WHERE id = ?`, folder === undefined ? article.folder : String(folder).trim().slice(0, 80),
    title.trim(),
    body === undefined ? article.body : String(body).slice(0, 60_000),
    positions === undefined ? article.positions : JSON.stringify(await cleanPositionIds(positions)),
    published === undefined ? article.published : (published ? 1 : 0),
    req.user.id,
    article.id
  );
  events.broadcast('knowledge', {});
  res.json({ article: shapeArticle(await db.get('SELECT * FROM knowledge_articles WHERE id = ?', article.id)) });
});

router.delete('/api/knowledge/:id', requireAuth, requireAdmin, async (req, res) => {
  await db.run('UPDATE knowledge_articles SET archived = 1 WHERE id = ?', Number(req.params.id));
  events.broadcast('knowledge', {});
  res.json({ ok: true });
});

module.exports = router;
