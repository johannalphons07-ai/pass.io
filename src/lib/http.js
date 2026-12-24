import crypto from 'node:crypto';

export function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function sendError(res, statusCode, message, code = 'ERROR') {
  sendJson(res, statusCode, { error: message, code });
}

export async function readJsonBody(req, maxBytes = 1_048_576) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = decodeURIComponent(pair.slice(idx + 1).trim());
    cookies[key] = val;
  }
  return cookies;
}

export function sanitizeUser(user) {
  if (!user) return null;
  const { password_hash: _ph, ...safe } = user;
  return safe;
}

// Header-based identity is an explicit opt-in used only by the automated test
// harness. It is never enabled by the production server, because trusting a
// client-supplied user id would let anyone impersonate the Admin account.
const headerAuthDatabases = new WeakSet();

export function enableHeaderAuth(db) {
  headerAuthDatabases.add(db);
}

export function getCurrentUser(db, req) {
  const cookies = parseCookies(req);
  if (cookies.pio_session) {
    const row = db
      .prepare(
        `SELECT u.* FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = ? AND s.expires_at > ?`
      )
      .get(cookies.pio_session, new Date().toISOString());
    if (row) return sanitizeUser(row);
  }

  const headerUserId = req.headers['x-user-id'];
  if (headerUserId && headerAuthDatabases.has(db)) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(headerUserId);
    if (user) return sanitizeUser(user);
  }

  return null;
}

export function requireUser(db, req, res) {
  const user = getCurrentUser(db, req);
  if (!user) {
    sendError(res, 401, 'Please sign in to continue.', 'AUTH_REQUIRED');
    return null;
  }
  return user;
}

export function createSession(db, userId) {
  const sessionId = `sess_${crypto.randomBytes(24).toString('hex')}`;
  const now = Date.now();
  const createdIso = new Date(now).toISOString();
  const expiresIso = new Date(now + 7 * 24 * 3_600_000).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    sessionId,
    userId,
    createdIso,
    expiresIso
  );
  return {
    sessionId,
    cookieHeader: `pio_session=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
  };
}

export function logAudit(db, actor, action, targetType, targetId, details = {}) {
  db.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_role, action, target_type, target_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `aud_${crypto.randomUUID().slice(0, 12)}`,
    actor?.id ?? null,
    actor?.role ?? 'system',
    action,
    targetType,
    targetId,
    JSON.stringify(details),
    new Date().toISOString()
  );
}
