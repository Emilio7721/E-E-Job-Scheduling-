const { db } = require('./db');

const PHONE = /^\+?[\d\s()\-.]{7,20}$/;
const isRouting = (v) => /^\d{9}$/.test(v)
  && [3, 7, 1, 3, 7, 1, 3, 7, 1].reduce((n, w, i) => n + w * Number(v[i]), 0) % 10 === 0;

// Every setting: its default, whether members may read it, and what makes a
// value acceptable (checked only when it is not blank).
const SETTINGS = {
  // Monday of the first pay period; every period runs 14 days from here.
  period_anchor: { value: '2026-01-05', members: true, ok: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v), error: 'Pay period start must be a date' },
  // The number text blasts are sent from. Blank falls back to TWILIO_FROM_NUMBER.
  sms_from_number: { value: '', ok: (v) => PHONE.test(v), error: 'That sending number does not look like a phone number' },
  // What the carrier charges per 160-character segment, used for the estimate.
  sms_price: { value: '0.0079', ok: (v) => Number(v) >= 0, error: 'Price per message must be a number' },
  // Guest tipping stays off until an admin decides the company wants it.
  tips_enabled: { value: '0', members: true, ok: (v) => v === '0' || v === '1', error: 'Tips are either on or off' },

  // Printed on every paystub; California requires the legal name and address.
  employer_name: { value: '' },
  employer_address: { value: '' },

  // What the company's bank assigns for sending ACH credits (direct deposit).
  ach_bank_name: { value: '' },
  ach_bank_routing: { value: '', ok: isRouting, error: 'That bank routing number is not valid' },
  ach_origin_id: { value: '', ok: (v) => /^[0-9A-Za-z ]{9,10}$/.test(v), error: 'The immediate origin ID is 9 or 10 characters' },
  ach_company_id: { value: '', ok: (v) => /^[0-9A-Za-z]{9,10}$/.test(v), error: 'The ACH company ID is 9 or 10 characters' },
};

async function getSettings() {
  const out = Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.value]));
  for (const r of await db.all('SELECT key, value FROM settings')) if (r.key in out) out[r.key] = r.value;
  return out;
}

async function settingsFor(user) {
  const all = await getSettings();
  if (user.role === 'admin') return all;
  return Object.fromEntries(Object.entries(all).filter(([k]) => SETTINGS[k].members));
}

module.exports = { SETTINGS, getSettings, settingsFor, isRouting };
