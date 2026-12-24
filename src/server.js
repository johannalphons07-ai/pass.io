import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from './db/schema.js';
import { seedDatabase } from './db/seed.js';
import { enableHeaderAuth, sendError } from './lib/http.js';
import { createQueueTicker } from './lib/queue.js';
import { SseHub } from './lib/sse.js';
import { handleAuthRoutes } from './routes/auth.js';
import { handleEventRoutes } from './routes/events.js';
import { handleBookingRoutes } from './routes/bookings.js';
import { handleResaleRoutes } from './routes/resale.js';
import { handleGateAndDashboardRoutes } from './routes/gate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

export function createApp(options = {}) {
  const dbPath = options.dbPath ?? path.resolve(__dirname, '../data/passio.db');
  const qrSecret = options.qrSecret ?? process.env.QR_SECRET ?? 'passio-dev-hmac-secret-2026';
  const db = createDatabase(dbPath);
  seedDatabase(db);
  // Test-only shortcut; the real server authenticates exclusively via signed-in sessions.
  if (options.allowHeaderAuth === true) {
    enableHeaderAuth(db);
  }

  const sseHub = new SseHub();
  const ticker = createQueueTicker(db, sseHub);
  if (options.enableQueueTicker !== false) {
    ticker.start();
  }

  const ctx = { db, sseHub, qrSecret };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      // SSE Stream
      if (req.method === 'GET' && pathname === '/api/stream') {
        const eventId = url.searchParams.get('eventId');
        return sseHub.subscribe(req, res, { eventId });
      }

      // API Routes
      if (pathname.startsWith('/api/')) {
        if ((await handleAuthRoutes(req, res, pathname, ctx)) !== false) return;
        if ((await handleEventRoutes(req, res, pathname, url, ctx)) !== false) return;
        if ((await handleBookingRoutes(req, res, pathname, ctx)) !== false) return;
        if ((await handleResaleRoutes(req, res, pathname, ctx)) !== false) return;
        if ((await handleGateAndDashboardRoutes(req, res, pathname, ctx)) !== false) return;
        return sendError(res, 404, 'API route not found', 'NOT_FOUND');
      }

      // Static files from public/
      const safeRelPath = pathname === '/' ? '/index.html' : pathname;
      const resolvedPath = path.resolve(PUBLIC_DIR, `.${safeRelPath}`);
      if (!resolvedPath.startsWith(PUBLIC_DIR)) {
        return sendError(res, 403, 'Forbidden', 'FORBIDDEN');
      }

      let targetFile = resolvedPath;
      if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
        // SPA fallback
        targetFile = path.join(PUBLIC_DIR, 'index.html');
      }

      const ext = path.extname(targetFile);
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(targetFile);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
      });
      res.end(content);
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) console.error('[server]', err);
      if (!res.headersSent) {
        sendError(res, status, err.message || 'Internal server error', err.code || 'SERVER_ERROR');
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  function close() {
    ticker.stop();
    server.close();
    db.close();
  }

  return { server, db, sseHub, ticker, close };
}

// Start server if executed directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.server.listen(port, () => {
    console.log(`pass.io running at http://localhost:${port}`);
  });
  process.on('SIGINT', () => {
    app.close();
    process.exit(0);
  });
}
