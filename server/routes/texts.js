const router = require('express').Router();
const { db, tx } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');
const { smsConfig, textMessageRow, deliverTextMessage } = require('../lib/sms');
const events = require('../lib/events');

router.get('/api/texts/config', requireAuth, requireAdmin, (req, res) => {
  const cfg = smsConfig();
  res.json({
    configured: cfg.configured,
    from_number: cfg.from,
    price: cfg.price,
    reachable: db.prepare(`SELECT COUNT(*) AS n FROM users WHERE phone IS NOT NULL AND phone != ''`).get().n,
    headcount: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
  });
});

router.get('/api/texts', requireAuth, requireAdmin, (req, res) => {
  const rows = db.prepare(`
    SELECT t.*, u.name AS sent_by_name, u.color AS sent_by_color
    FROM text_messages t LEFT JOIN users u ON u.id = t.created_by
    ORDER BY COALESCE(t.sent_at, t.scheduled_at, t.created_at) DESC, t.id DESC
    LIMIT 200
  `).all();
  res.json({ messages: rows.map(textMessageRow) });
});

router.get('/api/texts/:id', requireAuth, requireAdmin, (req, res) => {
  const row = db.prepare(`
    SELECT t.*, u.name AS sent_by_name, u.color AS sent_by_color
    FROM text_messages t LEFT JOIN users u ON u.id = t.created_by WHERE t.id = ?
  `).get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Message not found' });
  const recipients = db.prepare(`
    SELECT r.*, u.color AS user_color
    FROM text_recipients r LEFT JOIN users u ON u.id = r.user_id
    WHERE r.message_id = ? ORDER BY r.id
  `).all(row.id);
  res.json({ message: textMessageRow(row), recipients });
});

router.post('/api/texts', requireAuth, requireAdmin, (req, res) => {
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
    ? db.prepare('SELECT id, name, phone FROM users ORDER BY name').all()
    : db.prepare('SELECT id, name, phone FROM users WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name')
      .all(JSON.stringify(user_ids.map(Number)));
  if (!people.length) return res.status(400).json({ error: 'Nobody to send to yet' });

  const cfg = smsConfig();
  const info = db.prepare(`
    INSERT INTO text_messages (body, from_number, audience, scheduled_at, status, created_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(text, cfg.from, everyone ? 'all' : 'some', when, 'scheduled', req.user.id);
  const id = Number(info.lastInsertRowid);

  const addRecipient = db.prepare(
    'INSERT INTO text_recipients (message_id, user_id, name, phone) VALUES (?, ?, ?, ?)'
  );
  tx(() => { for (const p of people) addRecipient.run(id, p.id, p.name, p.phone || ''); });

  events.broadcast('texts', {});
  if (!when) {
    // Answer the browser now; the carrier round-trips in the background.
    deliverTextMessage(id).catch((err) => console.error('text send failed', err));
  }
  res.json({ ok: true, id, scheduled: !!when, recipients: people.length });
});

router.delete('/api/texts/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM text_messages WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Message not found' });
  if (row.status === 'scheduled') {
    // Still waiting on the clock — call it off rather than lose the record.
    db.prepare(`UPDATE text_messages SET status = 'canceled' WHERE id = ?`).run(id);
    db.prepare(`UPDATE text_recipients SET status = 'canceled' WHERE message_id = ? AND status = 'queued'`).run(id);
  } else {
    db.prepare('DELETE FROM text_messages WHERE id = ?').run(id);
  }
  events.broadcast('texts', {});
  res.json({ ok: true, canceled: row.status === 'scheduled' });
});

module.exports = router;
