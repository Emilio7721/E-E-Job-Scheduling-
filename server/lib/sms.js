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

function smsConfig() {
  const settings = getSettings();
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

function textMessageRow(row) {
  const counts = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(status IN ('delivered', 'app')) AS delivered,
           SUM(status = 'failed') AS failed,
           COALESCE(SUM(price), 0) AS price
    FROM text_recipients WHERE message_id = ?
  `).get(row.id);
  return {
    ...row,
    recipients: counts.total,
    delivered: counts.delivered || 0,
    failed: counts.failed || 0,
    price: Number(counts.price) || 0,
    segments: smsSegments(row.body),
  };
}

// Sends (or re-sends) everything still queued on one message. Runs one number
// at a time on purpose: a failure on one phone must not lose the rest, and each
// row records its own outcome.
async function deliverTextMessage(messageId) {
  const message = db.prepare('SELECT * FROM text_messages WHERE id = ?').get(messageId);
  if (!message || message.status === 'canceled') return;
  const cfg = smsConfig();
  const queued = db.prepare(`SELECT * FROM text_recipients WHERE message_id = ? AND status = 'queued'`).all(messageId);
  const segments = smsSegments(message.body);
  const mark = db.prepare(
    'UPDATE text_recipients SET status = ?, error = ?, price = ?, provider_id = ?, delivered_at = ? WHERE id = ?'
  );

  for (const r of queued) {
    const to = e164(r.phone);
    if (!to) {
      mark.run('no_number', 'No mobile number on file', 0, null, null, r.id);
      continue;
    }
    if (!cfg.configured) {
      // No carrier account: the app is the delivery channel.
      mark.run('app', '', 0, null, new Date().toISOString(), r.id);
      continue;
    }
    try {
      const sent = await sendOneSms({ to, body: message.body, cfg });
      mark.run('delivered', '', sent.price || segments * cfg.price, sent.id, new Date().toISOString(), r.id);
    } catch (err) {
      mark.run('failed', String(err.message).slice(0, 300), 0, null, null, r.id);
    }
  }

  // Everyone with the app also gets it in their pocket, so a text blast is
  // never missed by someone whose number bounced. The sender is left out —
  // they wrote it.
  const userIds = db.prepare(
    'SELECT user_id FROM text_recipients WHERE message_id = ? AND user_id IS NOT NULL AND user_id != ?'
  ).all(messageId, message.created_by || 0).map((r) => r.user_id);
  notify(userIds, {
    title: '💬 Message from the office',
    body: message.body.length > 160 ? message.body.slice(0, 157) + '…' : message.body,
    url: '/#/updates',
    category: 'texts',
  });

  const any = db.prepare(`SELECT COUNT(*) AS n FROM text_recipients WHERE message_id = ? AND status IN ('delivered', 'app')`)
    .get(messageId).n;
  db.prepare('UPDATE text_messages SET status = ?, sent_at = ? WHERE id = ?')
    .run(any ? 'sent' : 'failed', new Date().toISOString(), messageId);
  events.broadcast('texts', {});
}

// Scheduled blasts go out on the same one-minute sweep as shift reminders.
let sendingDueTexts = false;
async function sendDueTexts() {
  if (sendingDueTexts) return;
  sendingDueTexts = true;
  try {
    const due = db.prepare(
      `SELECT id FROM text_messages WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?`
    ).all(new Date().toISOString());
    for (const row of due) await deliverTextMessage(row.id);
  } catch (err) {
    console.error('scheduled text sweep failed', err);
  } finally {
    sendingDueTexts = false;
  }
}

module.exports = { smsConfig, smsSegments, textMessageRow, deliverTextMessage, sendDueTexts };
