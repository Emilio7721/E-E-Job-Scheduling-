const app = require('./server/app');
const { db } = require('./server/lib/db');
const events = require('./server/lib/events');
const { sendShiftReminders } = require('./server/lib/reminders');
const { sendDueTexts } = require('./server/lib/sms');

const PORT = process.env.PORT || 3000;

const server = app.listen(PORT, (err) => {
  if (err) throw err;
  console.log(`E&E Job Scheduling running on http://localhost:${PORT}`);
});

function sweep() {
  try { sendShiftReminders(); } catch (err) { console.error('reminder sweep failed', err); }
  sendDueTexts();
}
setInterval(sweep, 60 * 1000);
sweep();

// A redeploy sends SIGTERM: let requests finish, then close the database so
// its write-ahead log is folded back into app.db.
function shutdown() {
  server.close(() => { db.close(); process.exit(0); });
  events.closeAll();
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
