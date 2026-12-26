const { db } = require('./db');
const { notify } = require('./notify');
const events = require('./events');
const { getSettings } = require('./settings');

/* One message, typed once, sent to every phone in the team.
   The SMS leg goes out through a Twilio-compatible HTTP API when the account
   details are in the environment (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN /
   TWILIO_FROM_NUMBER). With no account configured the message still reaches
   everyone who has the app — as a push notification — and each recipient is
   recorded as 'app' so nobody is told a text went out when it did not. */

const SMS_ENDPOINT = process.env.TWILIO_API_BASE || 'https://api.twilio.com';

async function smsConfig() {
  const settings = await getSettings();
  const sid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
  const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
  const from = (settings.sms_from_number || process.env.TWILIO_FROM_NUMBER || '').trim();
  return {
    sid, token, from,
    price: Number(settings.sms_price) || 0,
    configured: !!(sid && token && from),
  };
}

// Digits as typed by the team, turned into what a carrier expects. A bare
// 10-digit US number is the common case here; anything already in +E.164 form
// (or a longer international number) is passed through.
function e164(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  if (raw.startsWith('+')) return '+' + raw.slice(1).replace(/\D/g, '');
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits.length >= 8 ? `+${digits}` : '';
}

// Carriers bill per segment: 160 GSM-7 characters, or 70 when the text needs
// unicode (emoji, curly quotes), dropping to 153/67 once it splits.
function smsSegments(body) {
  const text = String(body || '');
  const unicode = /[^\x00-\x7F]/.test(text);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  if (text.length === 0) return 0;
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

async function sendOneSms({ to, body, cfg }) {
  const res = await fetch(`${SMS_ENDPOINT}/2010-04-01/Accounts/${encodeURIComponent(cfg.sid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${cfg.sid}:${cfg.token}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: cfg.from, Body: body }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Carrier rejected the message (${res.status})`);
  return { id: data.sid || '', price: Math.abs(Number(data.price)) || 0 };
}

const TEXTS_QUERY = `
  SELECT t.*, u.name AS sent_by_name, u.color AS sent_by_color,
         c.recipients, c.delivered, c.failed, c.price
  FROM text_messages t LEFT JOIN users u ON u.id = t.created_by
  CROSS JOIN LATERAL (
    SELECT COUNT(*) AS recipients,
           COUNT(*) FILTER (WHERE status IN ('delivered', 'app')) AS delivered,
           COUNT(*) FILTER (WHERE status = 'failed') AS failed,
           COALESCE(SUM(price), 0) AS price
    FROM text_recipients WHERE message_id = t.id
  ) c`;
const shapeText = ({ claimed_at, ...row }) => ({ ...row, segments: smsSegments(row.body) });

// How long one attempt may hold a message before the sweep picks it up again.
const CLAIM_MS = 3 * 60 * 1000;
const AT_ONCE = 5;

/* Sends everything still queued on one message. Only one worker holds a message
   at a time, and each number is marked before it is dialled: if the work is cut
   short, the sweep finishes the rest without texting anyone twice. */
async function deliverTextMessage(messageId) {
  const now = Date.now();
  const message = await db.get(`
    UPDATE text_messages SET claimed_at = ? WHERE id = ? AND status = 'scheduled'
      AND (claimed_at IS NULL OR claimed_at < ?) RETURNING *
  `, new Date(now).toISOString(), messageId, new Date(now - CLAIM_MS).toISOString());
  if (!message) return;
  const cfg = await smsConfig();
  const segments = smsSegments(message.body);
  const mark = (id, status, { error = '', price = 0, provider = null, at = null } = {}) => db.run(
    'UPDATE text_recipients SET status = ?, error = ?, price = ?, provider_id = ?, delivered_at = ? WHERE id = ?',
    status, error, price, provider, at, id
  );
  await db.run(`
    UPDATE text_recipients SET status = 'failed', error = 'Interrupted while sending — it may or may not have arrived'
    WHERE message_id = ? AND status = 'sending'
  `, messageId);
  const queued = await db.all(`SELECT * FROM text_recipients WHERE message_id = ? AND status = 'queued' ORDER BY id`, messageId);

  if (!cfg.configured) {
    // No carrier account: the app is the delivery channel.
    const reachable = queued.filter((r) => e164(r.phone)).map((r) => r.id);
    await db.run(`UPDATE text_recipients SET status = 'app', delivered_at = ? WHERE id = ANY(?::bigint[])`, new Date().toISOString(), reachable);
    await db.run(`UPDATE text_recipients SET status = 'no_number', error = 'No mobile number on file' WHERE message_id = ? AND status = 'queued'`, messageId);
  } else {
    for (let i = 0; i < queued.length; i += AT_ONCE) {
      await Promise.all(queued.slice(i, i + AT_ONCE).map(async (r) => {
        const to = e164(r.phone);
        if (!to) return mark(r.id, 'no_number', { error: 'No mobile number on file' });
        await mark(r.id, 'sending');
        try {
          const sent = await sendOneSms({ to, body: message.body, cfg });
          await mark(r.id, 'delivered', { price: sent.price || segments * cfg.price, provider: sent.id, at: new Date().toISOString() });
        } catch (err) {
          await mark(r.id, 'failed', { error: String(err.message).slice(0, 300) });
        }
      }));
      await db.run('UPDATE text_messages SET claimed_at = ? WHERE id = ?', new Date().toISOString(), messageId);
    }
  }

  // Everyone with the app also gets it in their pocket, so a text blast is
  // never missed by someone whose number bounced. The sender is left out —
  // they wrote it.
  const userIds = (await db.all(
    'SELECT user_id FROM text_recipients WHERE message_id = ? AND user_id IS NOT NULL AND user_id != ?', messageId, message.created_by || 0
  )).map((r) => r.user_id);
  const any = await db.get(`SELECT 1 FROM text_recipients WHERE message_id = ? AND status IN ('delivered', 'app') LIMIT 1`, messageId);
  await db.run('UPDATE text_messages SET status = ?, sent_at = ? WHERE id = ?', any ? 'sent' : 'failed', new Date().toISOString(), messageId);
  await notify(userIds, {
    title: '💬 Message from the office',
    body: message.body.length > 160 ? message.body.slice(0, 157) + '…' : message.body,
    url: '/#/updates',
    category: 'texts',
  });
  events.broadcast('texts', {});
}

// Runs every minute: scheduled blasts that are due, and any that were cut short.
async function sendDueTexts() {
  const now = Date.now();
  const due = await db.all(`
    SELECT id FROM text_messages WHERE status = 'scheduled' AND (claimed_at IS NULL OR claimed_at < ?)
      AND (scheduled_at <= ? OR (scheduled_at IS NULL AND created_at < ?))
  `, new Date(now - CLAIM_MS).toISOString(), new Date(now).toISOString(),
  new Date(now - 60000).toISOString().slice(0, 19).replace('T', ' '));
  for (const { id } of due) await deliverTextMessage(id);
}

module.exports = { smsConfig, TEXTS_QUERY, shapeText, deliverTextMessage, sendDueTexts };
