const { db } = require('./db');

async function cleanPositionIds(raw) {
  if (!Array.isArray(raw)) return [];
  const known = new Set((await db.all('SELECT id FROM positions WHERE archived = 0')).map((p) => p.id));
  return [...new Set(raw.map(Number).filter((n) => known.has(n)))];
}

module.exports = { cleanPositionIds };
