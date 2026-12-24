/**
 * Lightweight Server-Sent Events (SSE) broadcaster for real-time queue & event updates.
 */
export class SseHub {
  constructor() {
    this.clients = new Set();
  }

  subscribe(req, res, filter = {}) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const client = { res, filter };
    this.clients.add(client);

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);

    const keepalive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, 15_000);

    req.on('close', () => {
      clearInterval(keepalive);
      this.clients.delete(client);
    });
  }

  broadcast(eventName, data, matchFn = null) {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) {
      if (matchFn && !matchFn(client.filter)) continue;
      if (!client.res.writableEnded) {
        client.res.write(payload);
      }
    }
  }
}
