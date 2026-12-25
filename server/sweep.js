const { withSession } = require('./lib/db');
const { sendShiftReminders } = require('./lib/reminders');
const { sendDueTexts } = require('./lib/sms');
const { forgetOldFailures } = require('./lib/auth');

// Once a minute: reminders for jobs about to start, and texts that are due.
async function sweep() {
  const { result, finish } = withSession(async () => {
    for (const job of [sendShiftReminders, sendDueTexts, forgetOldFailures]) {
      try { await job(); } catch (err) { console.error(`${job.name || 'sweep'} failed:`, err); }
    }
  });
  await result;
  await finish();
}
module.exports = { sweep };
