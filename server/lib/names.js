const { db } = require('./db');

// Paychex lists people as "Last, First Middle" while the app knows them as
// "First Last". Reduce both to the same key: first and last significant word,
// accent- and punctuation-free, so middle names and initials do not matter.
function nameKey(raw) {
  let text = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (text.includes(',')) {
    const [last, rest] = text.split(',');
    text = `${rest || ''} ${last}`;
  }
  const words = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) return '';
  return [words[0], words[words.length - 1]].sort().join('|');
}

// Called after a new signup: if payroll already listed this person, give them
// their Worker ID automatically.
// Looks up the payroll roster for a name without assigning anything — the new
// account confirms it is really them before the Worker ID is attached.
async function payrollMatchFor(userId, name) {
  const key = nameKey(name);
  if (!key) return null;
  const row = await db.get('SELECT display_name, worker_id FROM worker_id_roster WHERE name_key = ?', key);
  if (!row) return null;
  const taken = await db.get('SELECT id FROM users WHERE worker_id = ? AND id != ?', row.worker_id, userId);
  if (taken) return null;
  return row;
}

module.exports = { nameKey, payrollMatchFor };
