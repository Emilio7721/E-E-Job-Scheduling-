const router = require('express').Router();
const { db, tx, later } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { smsConfig, TEXTS_QUERY, shapeText, deliverTextMessage } = require('../lib/sms');
const events = require('../lib/events');

router.get('/api/texts/config', requireAuth, requireAdmin, async (req, res) => {
  const cfg = await smsConfig();
  res.json({
    configured: cfg.configured,
    from_number: cfg.from,
    price: cfg.price,
    reachable: (await db.get(`SELECT COUNT(*) AS n FROM users WHERE phone IS NOT NULL AND phone != ''`)).n,
    headcount: (await db.get('SELECT COUNT(*) AS n FROM users')).n,
  });

router.get('/api/texts', requireAuth, requireAdmin, async (req, res) => {
  const rows = await db.all(`${TEXTS_QUERY} ORDER BY COALESCE(t.sent_at, t.scheduled_at, t.created_at) DESC, t.id DESC LIMIT 200`);
  res.json({ messages: rows.map(shapeText) });
});
});

router.get('/api/texts/:id', requireAuth, requireAdmin, async (req, res) => {
  const row = await db.get(`${TEXTS_QUERY} WHERE t.id = ?`, Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Message not found' });
  const recipients = await db.all(`
    SELECT r.*, u.color AS user_color
    FROM text_recipients r LEFT JOIN users u ON u.id = r.user_id
    WHERE r.message_id = ? ORDER BY r.id
  `, row.id);
  res.json({ message: shapeText(row), recipients });
});

router.post('/api/texts', requireAuth, requireAdmin, async (req, res) => {
  const { body, scheduled_at = null, user_ids = null } = req.body || {};
  const text = String(body || '').trim();
  if (!text) return res.status(400).json({ error: 'Write the message first' });
  if (text.length > 1600) return res.status(400).json({ error: 'Keep the message under 1600 characters' });

  let when = null;
  if (scheduled_at) {
    const at = new Date(scheduled_at);
    if (Number.isNaN(at.getTime())) return res.status(400).json({ error: 'That send time is not a real date' });
    if (at.getTime() < Date.now() - 60 * 1000) return res.status(400).json({ error: 'Pick a send time in the future' });
    when = at.toISOString();
  }

  const everyone = !Array.isArray(user_ids) || user_ids.length === 0;
  const people = everyone
    ? await db.all('SELECT id, name, phone FROM users ORDER BY name')
    : await db.all('SELECT id, name, phone FROM users WHERE id = ANY(?::bigint[]) ORDER BY name', user_ids.map(Number));
  if (!people.length) return res.status(400).json({ error: 'Nobody to send to yet' });

  const cfg = await smsConfig();
  const id = await tx(async () => {
    const newId = await db.insert(`
      INSERT INTO text_messages (body, from_number, audience, scheduled_at, status, created_by) VALUES (?, ?, ?, ?, 'scheduled', ?)
    `, text, cfg.from, everyone ? 'all' : 'some', when, req.user.id);
    await db.insertMany('text_recipients', ['message_id', 'user_id', 'name', 'phone'], people.map((p) => [newId, p.id, p.name, p.phone || '']));
    return newId;
  });

  events.broadcast('texts', {});
  if (!when) later(() => deliverTextMessage(id)); // the browser gets its answer now, the carrier round-trips follow
  res.json({ ok: true, id, scheduled: !!when, recipients: people.length });
});

router.delete('/api/texts/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await db.get('SELECT * FROM text_messages WHERE id = ?', id);
  if (!row) return res.status(404).json({ error: 'Message not found' });
  if (row.status === 'scheduled') {
    // Still waiting on the clock — call it off rather than lose the record.
    await db.run(`UPDATE text_messages SET status = 'canceled' WHERE id = ?`, id);
    await db.run(`UPDATE text_recipients SET status = 'canceled' WHERE message_id = ? AND status = 'queued'`, id);
  } else {
    await db.run('DELETE FROM text_messages WHERE id = ?', id);
  }
  events.broadcast('texts', {});
  res.json({ ok: true, canceled: row.status === 'scheduled' });
});

module.exports = router;
