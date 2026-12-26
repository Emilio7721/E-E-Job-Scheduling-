const { db } = require('./db');

function cleanPositionIds(raw) {
  if (!Array.isArray(raw)) return [];
  const known = new Set(db.prepare('SELECT id FROM positions WHERE archived = 0').all().map((p) => p.id));
  return [...new Set(raw.map(Number).filter((n) => known.has(n)))];
}

module.exports = { cleanPositionIds };
