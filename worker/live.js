import { DurableObject } from 'cloudflare:workers';

/* The one place every open screen is connected to. It sleeps while nothing is
   happening — connections stay up — so it costs next to nothing. */
export class Live extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // worker/index.js has already checked who this is.
  fetch(request) {
    const { 0: phone, 1: ours } = new WebSocketPair();
    this.ctx.acceptWebSocket(ours, [request.headers.get('x-user')]);
    return new Response(null, { status: 101, webSocket: phone });
  }

  // batch: [{ to: [user ids] or null for everyone, event, data }]
  send(batch) {
    for (const { to, event, data } of batch) {
      const text = JSON.stringify({ event, data });
      const sockets = to ? to.flatMap((id) => this.ctx.getWebSockets(String(id))) : this.ctx.getWebSockets();
      for (const ws of sockets) { try { ws.send(text); } catch { /* it just closed */ } }
    }
  }

  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already gone */ } }
}
