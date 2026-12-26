import { httpServerHandler } from 'cloudflare:node';
import { env, waitUntil } from 'cloudflare:workers';
import app from '../server/app.js';
import auth from '../server/lib/auth.js';
import database from '../server/lib/db.js';
import events from '../server/lib/events.js';
import { sweep } from '../server/sweep.js';

export { Live } from './live.js';

const live = () => env.LIVE.get(env.LIVE.idFromName('everyone'));
database.useDatabase(() => env.HYPERDRIVE.connectionString);
events.useDelivery((batch) => live().send(batch));
app.background = waitUntil;

app.listen(3000);
const api = httpServerHandler({ port: 3000 });

function openLive(request) {
  const { host, origin } = new URL(request.url);
  const from = request.headers.get('Origin');
  if (request.headers.get('Upgrade') !== 'websocket' || (from && from !== origin && new URL(from).host !== host)) return new Response(null, { status: 400 });
  const user = auth.verifyToken(auth.tokenFromReq({ headers: Object.fromEntries(request.headers) }));
  if (!user) return new Response(null, { status: 401 });
  return live().fetch(new Request(request, { headers: { Upgrade: 'websocket', 'x-user': String(user) } }));
}

export default {
  async fetch(request, _env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/live') return openLive(request);
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/t/')) {
      const headers = new Headers(request.headers);
      headers.set('X-Forwarded-Proto', url.protocol.slice(0, -1));
      headers.delete('X-Forwarded-Host');
      return api.fetch(new Request(request, { headers }), _env, ctx);
    }
    // Not one of the app's files. A script from an older version is really
    // gone; any other address is the app itself.
    if (url.pathname.startsWith('/assets/') || !['GET', 'HEAD'].includes(request.method)) {
      return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    return env.ASSETS.fetch(new URL('/', url));
  },

  scheduled: (_event, _env, ctx) => { ctx.waitUntil(sweep()); },
};
