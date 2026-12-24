import { logAudit, readJsonBody, requireUser, sendError, sendJson } from '../lib/http.js';
import { getPlatformSettings } from '../lib/policy.js';
import { verifyRotatingQr } from '../lib/qr.js';
import { enrichEvent } from './events.js';

export async function handleGateAndDashboardRoutes(req, res, pathname, { db, sseHub, qrSecret }) {
  const settings = getPlatformSettings(db);

  // Gate QR Verifier (Host / Admin)
  if (req.method === 'POST' && pathname === '/api/gate/verify') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    if (user.role !== 'host' && user.role !== 'admin') {
      return sendError(res, 403, 'Host or Admin role required for gate verification', 'FORBIDDEN');
    }

    const body = await readJsonBody(req);
    const payload = String(body.payload || '').trim();
    const checkIn = Boolean(body.checkIn);

    const parts = payload.split(':');
    const ticketId = parts.length === 4 ? parts[1] : null;
    const ticket = ticketId ? db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId) : null;
    const event = ticket ? db.prepare('SELECT * FROM events WHERE id = ?').get(ticket.event_id) : null;

    if (ticket && event && user.role === 'host' && event.host_id !== user.id) {
      return sendError(res, 403, 'You can only verify tickets for your own hosted events', 'FORBIDDEN');
    }

    const result = verifyRotatingQr(payload, ticket, event, qrSecret, Date.now());
    let checkedInNow = false;

    if (result.valid && checkIn && ticket) {
      const nowIso = new Date().toISOString();
      db.prepare("UPDATE tickets SET status = 'CHECKED_IN', checked_in_at = ? WHERE id = ? AND status = 'ACTIVE'").run(
        nowIso,
        ticket.id
      );
      checkedInNow = true;
      logAudit(db, user, 'GATE_CHECK_IN', 'ticket', ticket.id, { eventId: event.id, slot: result.slot });
      sseHub.broadcast('events_changed', { eventId: event.id });
    }

    const owner = ticket ? db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(ticket.owner_id) : null;
    const tier = ticket ? db.prepare('SELECT name FROM ticket_tiers WHERE id = ?').get(ticket.tier_id) : null;

    return sendJson(res, 200, {
      result,
      checkedInNow,
      ticketInfo: ticket
        ? {
            id: ticket.id,
            status: checkedInNow ? 'CHECKED_IN' : ticket.status,
            eventTitle: event?.title,
            tierName: tier?.name,
            ownerName: owner?.name,
            transferVersion: ticket.transfer_version,
          }
        : null,
    });
  }

  // Host Dashboard
  if (req.method === 'GET' && pathname === '/api/host/dashboard') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    if (user.role !== 'host' && user.role !== 'admin') {
      return sendError(res, 403, 'Host or Admin role required', 'FORBIDDEN');
    }

    const events = user.role === 'admin'
      ? db.prepare('SELECT e.*, u.name AS host_name FROM events e JOIN users u ON u.id = e.host_id ORDER BY e.start_time ASC').all()
      : db.prepare('SELECT e.*, u.name AS host_name FROM events e JOIN users u ON u.id = e.host_id WHERE e.host_id = ? ORDER BY e.start_time ASC').all(user.id);

    const enrichedEvents = events.map((e) => enrichEvent(db, e, settings));
    const eventIds = enrichedEvents.map((e) => e.id);

    let stats = { totalRevenue: 0, ticketsSold: 0, checkedIn: 0, activeWaitlist: 0, resaleVolume: 0 };
    if (eventIds.length > 0) {
      const placeholders = eventIds.map(() => '?').join(',');
      const revRow = db
        .prepare(
          `SELECT COALESCE(SUM(purchase_price), 0) AS rev, COUNT(*) AS cnt
           FROM tickets WHERE event_id IN (${placeholders}) AND status != 'CANCELLED'`
        )
        .get(...eventIds);
      const chkRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM tickets WHERE event_id IN (${placeholders}) AND status = 'CHECKED_IN'`
        )
        .get(...eventIds);
      const wlRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM waitlist_entries WHERE event_id IN (${placeholders}) AND status = 'WAITING'`
        )
        .get(...eventIds);
      const rslRow = db
        .prepare(
          `SELECT COALESCE(SUM(asking_price), 0) AS vol FROM resale_listings WHERE event_id IN (${placeholders}) AND status = 'SOLD'`
        )
        .get(...eventIds);

      stats = {
        totalRevenue: revRow.rev,
        ticketsSold: revRow.cnt,
        checkedIn: chkRow.cnt,
        activeWaitlist: wlRow.cnt,
        resaleVolume: rslRow.vol,
      };
    }

    const recentTickets = eventIds.length
      ? db
          .prepare(
            `SELECT t.id, t.status, t.purchase_price, t.transfer_version, t.checked_in_at,
                    e.title AS event_title, tt.name AS tier_name, u.name AS owner_name
             FROM tickets t
             JOIN events e ON e.id = t.event_id
             JOIN ticket_tiers tt ON tt.id = t.tier_id
             JOIN users u ON u.id = t.owner_id
             WHERE t.event_id IN (${eventIds.map(() => '?').join(',')})
             ORDER BY t.created_at DESC LIMIT 12`
          )
          .all(...eventIds)
      : [];

    return sendJson(res, 200, { stats, events: enrichedEvents, recentTickets, settings });
  }

  // Admin Dashboard
  if (req.method === 'GET' && pathname === '/api/admin/dashboard') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    if (user.role !== 'admin') {
      return sendError(res, 403, 'Admin role required', 'FORBIDDEN');
    }

    const events = db
      .prepare('SELECT e.*, u.name AS host_name FROM events e JOIN users u ON u.id = e.host_id ORDER BY e.created_at DESC')
      .all()
      .map((e) => enrichEvent(db, e, settings));

    const gmvRow = db
      .prepare("SELECT COALESCE(SUM(purchase_price), 0) AS gmv, COUNT(*) AS cnt FROM tickets WHERE status != 'CANCELLED'")
      .get();
    const refundRow = db
      .prepare("SELECT COALESCE(SUM(refund_amount), 0) AS refunded, COUNT(*) AS cnt FROM tickets WHERE status = 'CANCELLED'")
      .get();
    const resaleRow = db
      .prepare("SELECT COALESCE(SUM(asking_price), 0) AS vol, COALESCE(SUM(platform_fee), 0) AS fees, COUNT(*) AS cnt FROM resale_listings WHERE status = 'SOLD'")
      .get();
    const listedRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM resale_listings WHERE status = 'LISTED'")
      .get();
    const queueRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM waitlist_entries WHERE status = 'WAITING'")
      .get();

    const auditLogs = db
      .prepare(
        `SELECT a.*, u.name AS actor_name
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         ORDER BY a.created_at DESC LIMIT 30`
      )
      .all();

    return sendJson(res, 200, {
      kpis: {
        gmv: gmvRow.gmv,
        activeTickets: gmvRow.cnt,
        totalRefunded: refundRow.refunded,
        cancelledCount: refundRow.cnt,
        resaleSoldVolume: resaleRow.vol,
        resaleFeesEarned: resaleRow.fees,
        resaleActiveCount: listedRow.cnt,
        waitingInQueues: queueRow.cnt,
      },
      events,
      settings,
      auditLogs,
    });
  }

  return false;
}
