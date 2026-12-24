import crypto from 'node:crypto';
import { hashPassword, verifyPassword } from '../lib/auth.js';
import {
  createSession,
  getCurrentUser,
  logAudit,
  parseCookies,
  readJsonBody,
  requireUser,
  sanitizeUser,
  sendError,
  sendJson,
} from '../lib/http.js';
import { getPlatformSettings } from '../lib/policy.js';

export async function handleAuthRoutes(req, res, pathname, { db }) {
  if (req.method === 'GET' && pathname === '/api/auth/me') {
    let user = getCurrentUser(db, req);
    const cookies = parseCookies(req);
    const extraHeaders = {};

    // Visitors are not automatically logged in; they must sign in via /api/auth/login
    // to establish a session. This prevents unauthorized default access to demo accounts.
    if (!user && cookies.pio_logged_out !== '1' && !req.headers['x-user-id']) {
      // Do not auto-login as default customer; user must explicitly authenticate.
    }

    const personas = db
      .prepare(
        "SELECT id, name, email, role, wallet_balance FROM users WHERE id IN ('usr_aarav', 'usr_maya', 'usr_rohan', 'usr_host', 'usr_host2', 'usr_admin') ORDER BY CASE role WHEN 'user' THEN 1 WHEN 'host' THEN 2 ELSE 3 END, name ASC"
      )
      .all();
    const settings = getPlatformSettings(db);
    return sendJson(res, 200, { user, personas, settings }, extraHeaders);
  }

  if (req.method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const role = body.role === 'host' ? 'host' : 'user';

    if (!name || !email || password.length < 6) {
      return sendError(
        res,
        400,
        'Name, valid email, and password (min 6 characters) are required.',
        'VALIDATION_ERROR'
      );
    }

    const existing = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
    if (existing) {
      return sendError(res, 409, 'An account with this email already exists.', 'EMAIL_EXISTS');
    }

    const userId = `usr_${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const passwordHash = hashPassword(password);
    const walletBalance = role === 'host' ? 50000 : 25000;

    db.prepare(
      'INSERT INTO users (id, name, email, password_hash, role, wallet_balance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(userId, name, email, passwordHash, role, walletBalance, nowIso);

    const user = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
    const { cookieHeader } = createSession(db, userId);
    logAudit(db, user, 'USER_REGISTER', 'user', userId, { role });
    return sendJson(res, 201, { user }, {
      'Set-Cookie': [cookieHeader, 'pio_logged_out=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'],
    });
  }

  if (req.method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (!email || !password) {
      return sendError(res, 400, 'Email and password are required.', 'VALIDATION_ERROR');
    }

    const row = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
    if (!row || !verifyPassword(password, row.password_hash)) {
      return sendError(res, 401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const user = sanitizeUser(row);
    const { cookieHeader } = createSession(db, user.id);
    logAudit(db, user, 'USER_LOGIN', 'user', user.id, {});
    return sendJson(res, 200, { user }, {
      'Set-Cookie': [cookieHeader, 'pio_logged_out=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'],
    });
  }

  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const cookies = parseCookies(req);
    if (cookies.pio_session) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(cookies.pio_session);
    }
    return sendJson(
      res,
      200,
      { loggedOut: true },
      {
        'Set-Cookie': [
          'pio_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
          'pio_logged_out=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800',
        ],
      }
    );
  }

  // Demo quick-switch is restricted to Customer accounts; Host & Admin require password login
  if (req.method === 'POST' && pathname === '/api/auth/switch') {
    const body = await readJsonBody(req);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(body.userId);
    if (!target) {
      return sendError(res, 404, 'User persona not found', 'USER_NOT_FOUND');
    }
    if (target.role !== 'user') {
      return sendError(
        res,
        403,
        'Host and Admin accounts must sign in using email and password.',
        'PASSWORD_REQUIRED'
      );
    }
    const { cookieHeader } = createSession(db, target.id);
    return sendJson(res, 200, { user: sanitizeUser(target) }, {
      'Set-Cookie': [cookieHeader, 'pio_logged_out=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'],
    });
  }

  if (req.method === 'POST' && pathname === '/api/auth/topup') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const body = await readJsonBody(req);
    const amount = Math.min(50000, Math.max(500, Math.round(Number(body.amount) || 5000)));
    db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(amount, user.id);
    const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id));
    return sendJson(res, 200, { user: updated, added: amount });
  }

  return false;
}
