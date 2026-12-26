const { session, later } = require('./db');

/* Live updates to open screens: new messages, schedule changes, alerts. What a
   request has to say is collected and goes out together, after it is saved.
   On Cloudflare the delivery is worker/live.js. */

let deliver = async () => {};
const useDelivery = (fn) => { deliver = fn; };

function say(to, event, data) {
  const { events } = session();
  if (!events.length) later(() => deliver(events.splice(0)));
  events.push({ to, event, data });
}

module.exports = {
  useDelivery,
  sendTo: (userId, event, data) => say([userId], event, data),
  sendToMany: (userIds, event, data) => say([...new Set(userIds)], event, data),
  broadcast: (event, data) => say(null, event, data),
};
