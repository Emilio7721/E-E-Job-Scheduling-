const test = require('node:test');
const assert = require('node:assert/strict');
require('./helper');
const { caOvertime } = require('../server/lib/time');

const H = 3600000;
const monday = Date.UTC(2026, 10, 2);
const week = (...hours) => {
  const days = hours.map((h, i) => ({ date: new Date(monday + i * 86400000).toISOString().slice(0, 10), paidMs: h * H })).filter((d) => d.paidMs);
  const { regularMs, ot15Ms, ot20Ms } = caOvertime(days);
  return [regularMs / H, ot15Ms / H, ot20Ms / H];
};

test('California overtime', () => {
  assert.deepEqual(week(8, 8, 8, 8, 8), [40, 0, 0]);
  assert.deepEqual(week(10), [8, 2, 0]); // over 8 in a day
  assert.deepEqual(week(13), [8, 4, 1]); // over 12 in a day
  assert.deepEqual(week(8, 8, 8, 8, 8, 5), [40, 5, 0]); // over 40 in a week
  assert.deepEqual(week(10, 10, 10, 10), [32, 8, 0]); // no hour counted twice
  assert.deepEqual(week(4, 4, 4, 4, 4, 4, 10), [24, 8, 2]); // seventh day in a row
  assert.deepEqual(week(4, 4, 4, 0, 4, 4, 10), [28, 2, 0]); // six days is not seven
});
