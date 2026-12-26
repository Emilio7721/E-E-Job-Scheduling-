// Server-Sent Events hub: keeps one open connection per browser tab and
// pushes realtime events (chat messages, schedule changes, notifications).

const clients = new Map(); // userId -> Set<res>

function addClient(userId, res) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(res);
  res.on('close', () => {
    const set = clients.get(userId);
    set?.delete(res);
    if (set?.size === 0) clients.delete(userId);
  });
}

function write(userIds, frame) {
  for (const id of userIds) for (const res of clients.get(id) || []) res.write(frame);
}
const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const sendTo = (userId, event, data) => write([userId], frame(event, data));
const sendToMany = (userIds, event, data) => write(new Set(userIds), frame(event, data));
const broadcast = (event, data) => write(clients.keys(), frame(event, data));

// One timer keeps every connection alive, rather than one timer each.
setInterval(() => write(clients.keys(), ': ping\n\n'), 25000).unref();

function closeAll() {
  for (const set of clients.values()) for (const res of set) res.end();
}

module.exports = { addClient, sendTo, sendToMany, broadcast, closeAll };
