import crypto from 'node:crypto';
import { logAudit, readJsonBody, requireUser, sanitizeUser, sendError, sendJson } from '../lib/http.js';
import { evaluateCancellation, evaluateResaleBounds, getPlatformSettings } from '../lib/policy.js';
import { generateRotatingQr, isTicketExpired } from '../lib/qr.js';
import { findSeatTier, parseSeatLayout } from '../lib/seating.js';
import {
  admitBatch,
  computeUserQueueState,
  getEventAvailability,
  getQueueSummary,
  joinQueue,
  leaveQueue,
} from '../lib/queue.js';

export async function handleBookingRoutes(req, res, pathname, { db, sseHub, qrSecret }) {
  const settings = getPlatformSettings(db);

  // Queue join
  const qJoin = pathname.match(/^\/api\/events\/([^/]+)\/queue\/join$/);
  if (req.method === 'POST' && qJoin) {
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(qJoin[1]);
    if (!event) return sendError(res, 404, 'Event not found', 'EVENT_NOT_FOUND');
    if (event.status !== 'approved') return sendError(res, 400, 'Event sales are not active', 'EVENT_INACTIVE');
    const user = requireUser(db, req, res);
    if (!user) return true;
    const state = joinQueue(db, event, user.id);
    sseHub.broadcast('queue_update', { eventId: event.id, ...getQueueSummary(db, event.id), ts: Date.now() });
    return sendJson(res, 200, { queueState: state });
  }

  // Queue status
  const qStatus = pathname.match(/^\/api\/events\/([^/]+)\/queue\/status$/);
  if (req.method === 'GET' && qStatus) {
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(qStatus[1]);
    if (!event) return sendError(res, 404, 'Event not found', 'EVENT_NOT_FOUND');
    const user = requireUser(db, req, res);
    if (!user) return true;
    return sendJson(res, 200, { queueState: computeUserQueueState(db, event, user.id) });
  }

  // Queue leave
  const qLeave = pathname.match(/^\/api\/events\/([^/]+)\/queue\/leave$/);
  if (req.method === 'POST' && qLeave) {
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(qLeave[1]);
    if (!event) return sendError(res, 404, 'Event not found', 'EVENT_NOT_FOUND');
    const user = requireUser(db, req, res);
    if (!user) return true;
    leaveQueue(db, event.id, user.id);
    sseHub.broadcast('queue_update', { eventId: event.id, ...getQueueSummary(db, event.id), ts: Date.now() });
    return sendJson(res, 200, { queueState: computeUserQueueState(db, event, user.id) });
  }

  // Host/Admin manual queue batch admit
  const qAdmit = pathname.match(/^\/api\/events\/([^/]+)\/queue\/admit$/);
  if (req.method === 'POST' && qAdmit) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(qAdmit[1]);
    if (!event) return sendError(res, 404, 'Event not found', 'EVENT_NOT_FOUND');
    if (user.role !== 'admin' && (user.role !== 'host' || event.host_id !== user.id)) {
      return sendError(res, 403, 'Host or Admin permission required', 'FORBIDDEN');
    }
    const body = await readJsonBody(req);
    const count = Math.max(1, Math.min(20, Number(body.count) || event.queue_batch_size || 2));
    const mode = body.mode === 'standby' ? 'standby' : 'queue';
    const admitted = admitBatch(db, event.id, mode, count);
    logAudit(db, user, 'QUEUE_MANUAL_ADMIT', 'event', event.id, { mode, count: admitted.length });
    sseHub.broadcast('queue_update', { eventId: event.id, ...getQueueSummary(db, event.id), ts: Date.now() });
    return sendJson(res, 200, { admittedCount: admitted.length, summary: getQueueSummary(db, event.id) });
  }

  // Demo Payment Gateway (always succeeds for simulated checkout)
  if (req.method === 'POST' && pathname === '/api/payments/demo') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const body = await readJsonBody(req);
    const amount = Math.max(0, Math.round(Number(body.amount) || 0));
    const method = ['upi', 'card', 'netbanking', 'wallet'].includes(body.method) ? body.method : 'upi';
    const paymentRef = `pay_demo_${crypto.randomBytes(6).toString('hex')}`;
    return sendJson(res, 200, {
      success: true,
      status: 'AUTHORIZED',
      gateway: 'pass.io DemoPay',
      method,
      amount,
      paymentRef,
      authorizedAt: new Date().toISOString(),
    });
  }

  // Book Tickets
  if (req.method === 'POST' && pathname === '/api/bookings') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const body = await readJsonBody(req);
    const { eventId, tierId, quantity = 1, reservationToken, seatLabels, paymentMethod = 'wallet', paymentRef } = body;
    const requestedSeats = Array.isArray(seatLabels)
      ? seatLabels.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const qty = requestedSeats.length > 0 ? requestedSeats.length : Math.max(1, Math.min(6, Math.round(Number(quantity) || 1)));
    const useDemoGateway = ['upi', 'card', 'netbanking', 'demo'].includes(paymentMethod);

    if (requestedSeats.length > 0 && new Set(requestedSeats).size !== requestedSeats.length) {
      return sendError(res, 400, 'Duplicate seats selected.', 'DUPLICATE_SEATS');
    }
    if (requestedSeats.length > 6) {
      return sendError(res, 400, 'Maximum 6 seats per booking.', 'TOO_MANY_SEATS');
    }

    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
    if (!event) return sendError(res, 404, 'Event not found', 'EVENT_NOT_FOUND');
    if (event.status !== 'approved') return sendError(res, 400, 'Event is not open for booking', 'EVENT_INACTIVE');
    if (Date.parse(event.end_time) < Date.now()) {
      return sendError(res, 400, 'This event has already ended', 'EVENT_ENDED');
    }

    const tier = db.prepare('SELECT * FROM ticket_tiers WHERE id = ? AND event_id = ?').get(tierId, eventId);
    if (!tier) return sendError(res, 404, 'Ticket tier not found', 'TIER_NOT_FOUND');

    // Custom seated layouts must be booked seat-by-seat, and every seat must
    // exist in the map and belong to the selected tier.
    const seatLayout = parseSeatLayout(event.seat_layout_json);
    if (seatLayout) {
      if (requestedSeats.length === 0) {
        return sendError(res, 400, 'Select your seats before booking this event.', 'SEAT_REQUIRED');
      }
      for (const label of requestedSeats) {
        const seatTier = findSeatTier(seatLayout, label);
        if (!seatTier) {
          return sendError(res, 400, `Seat ${label} is not part of this event's seat map.`, 'INVALID_SEAT');
        }
        if (seatTier !== tier.id) {
          return sendError(
            res,
            400,
            `Seat ${label} belongs to a different ticket category. Choose one category per booking.`,
            'SEAT_TIER_MISMATCH'
          );
        }
      }
    }

    // Enforce Waitlisting reservation token if waitlisting is enabled
    let admittedEntry = null;
    if (event.queue_enabled) {
      if (!reservationToken) {
        return sendError(res, 409, 'This high-demand sale uses Waitlisting. Join the waitlist first.', 'QUEUE_REQUIRED');
      }
      admittedEntry = db
        .prepare(
          `SELECT * FROM waitlist_entries
           WHERE event_id = ? AND user_id = ? AND reservation_token = ? AND status = 'ADMITTED'`
        )
        .get(eventId, user.id, reservationToken);

      if (!admittedEntry || Date.parse(admittedEntry.expires_at) <= Date.now()) {
        return sendError(res, 409, 'Waitlist admission token is invalid or expired. Rejoin waitlist.', 'QUEUE_TOKEN_INVALID');
      }
    }

    const totalCost = tier.price * qty;

    db.exec('BEGIN');
    const createdTicketIds = [];
    try {
      const freshTier = db.prepare('SELECT * FROM ticket_tiers WHERE id = ?').get(tierId);
      if (freshTier.available_qty < qty) {
        db.exec('ROLLBACK');
        return sendError(res, 409, `Only ${freshTier.available_qty} tickets left in ${freshTier.name}.`, 'SOLD_OUT');
      }

      if (requestedSeats.length > 0) {
        const conflict = db
          .prepare(
            `SELECT seat_label FROM tickets
             WHERE event_id = ? AND status != 'CANCELLED' AND seat_label IN (${requestedSeats.map(() => '?').join(',')})
             LIMIT 1`
          )
          .get(eventId, ...requestedSeats);
        if (conflict) {
          db.exec('ROLLBACK');
          return sendError(res, 409, `Seat ${conflict.seat_label} was just booked by someone else.`, 'SEAT_TAKEN');
        }
      }

      if (!useDemoGateway) {
        const freshUser = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
        if (freshUser.wallet_balance < totalCost) {
          db.exec('ROLLBACK');
          return sendError(
            res,
            402,
            `Insufficient wallet balance (need ₹${totalCost}, have ₹${freshUser.wallet_balance}). Use Demo Payment Gateway or top up.`,
            'INSUFFICIENT_FUNDS'
          );
        }
        db.prepare('UPDATE users SET wallet_balance = wallet_balance - ? WHERE id = ?').run(totalCost, user.id);
      }

      db.prepare('UPDATE ticket_tiers SET available_qty = available_qty - ? WHERE id = ?').run(qty, tierId);

      const nowIso = new Date().toISOString();
      const insertTicket = db.prepare(`
        INSERT INTO tickets (
          id, event_id, tier_id, owner_id, original_buyer_id, purchase_price, seat_label,
          qr_secret, transfer_version, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'ACTIVE', ?)
      `);

      for (let i = 0; i < qty; i++) {
        const ticketId = `tkt_${crypto.randomBytes(6).toString('hex')}`;
        const secret = crypto.randomBytes(16).toString('hex');
        const seatLabel = requestedSeats[i] || '';
        insertTicket.run(ticketId, eventId, tierId, user.id, user.id, tier.price, seatLabel, secret, nowIso);
        createdTicketIds.push(ticketId);
      }

      if (admittedEntry) {
        db.prepare("UPDATE waitlist_entries SET status = 'COMPLETED' WHERE id = ?").run(admittedEntry.id);
      }

      logAudit(db, user, 'BOOK_TICKETS', 'event', eventId, {
        tierId,
        quantity: qty,
        totalCost,
        seatLabels: requestedSeats,
        paymentMethod,
        paymentRef: paymentRef || null,
        ticketIds: createdTicketIds,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    sseHub.broadcast('events_changed', { eventId });
    const tickets = db
      .prepare(
        `SELECT t.*, e.title AS event_title, e.venue, e.city, e.start_time, e.end_time, tt.name AS tier_name
         FROM tickets t
         JOIN events e ON e.id = t.event_id
         JOIN ticket_tiers tt ON tt.id = t.tier_id
         WHERE t.id IN (${createdTicketIds.map(() => '?').join(',')})`
      )
      .all(...createdTicketIds);

    const updatedUser = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id));
    return sendJson(res, 201, { tickets, user: updatedUser });
  }

  // List current user's tickets
  if (req.method === 'GET' && pathname === '/api/tickets') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const rows = db
      .prepare(
        `SELECT t.*,
                e.title AS event_title, e.subtitle AS event_subtitle, e.category, e.city, e.venue,
                e.start_time, e.end_time, e.poster_theme, e.cancellation_policy, e.admin_policy_override,
                e.resale_enabled, e.max_resale_markup_pct, e.status AS event_status,
                tt.name AS tier_name, tt.perks AS tier_perks,
                rl.id AS resale_listing_id, rl.asking_price AS resale_asking_price
         FROM tickets t
         JOIN events e ON e.id = t.event_id
         JOIN ticket_tiers tt ON tt.id = t.tier_id
         LEFT JOIN resale_listings rl ON rl.ticket_id = t.id AND rl.status = 'LISTED'
         WHERE t.owner_id = ?
         ORDER BY CASE t.status WHEN 'ACTIVE' THEN 1 WHEN 'RESALE_LISTED' THEN 2 WHEN 'CHECKED_IN' THEN 3 ELSE 4 END, e.start_time ASC`
      )
      .all(user.id);

    const nowMs = Date.now();
    const enriched = rows.map((row) => {
      const eventObj = {
        id: row.event_id,
        start_time: row.start_time,
        end_time: row.end_time,
        cancellation_policy: row.cancellation_policy,
        admin_policy_override: row.admin_policy_override,
        resale_enabled: row.resale_enabled,
        max_resale_markup_pct: row.max_resale_markup_pct,
        status: row.event_status,
      };
      const effectiveStatus = isTicketExpired(row, eventObj, nowMs) && row.status === 'ACTIVE' ? 'EXPIRED' : row.status;
      const ticketObj = { ...row, status: effectiveStatus };
      const qr = generateRotatingQr(ticketObj, eventObj, qrSecret, nowMs);
      const cancelEval = evaluateCancellation(ticketObj, eventObj, settings, nowMs);
      const resaleBounds = evaluateResaleBounds(ticketObj, eventObj, settings);
      return {
        ...ticketObj,
        qr,
        cancelEval,
        resaleBounds,
      };
    });

    return sendJson(res, 200, { tickets: enriched });
  }

  // Fresh 30s rotating QR endpoint for a specific ticket
  const qrMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/qr$/);
  if (req.method === 'GET' && qrMatch) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(qrMatch[1]);
    if (!ticket) return sendError(res, 404, 'Ticket not found', 'TICKET_NOT_FOUND');
    if (ticket.owner_id !== user.id && user.role !== 'admin') {
      return sendError(res, 403, 'You do not own this ticket', 'FORBIDDEN');
    }
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(ticket.event_id);
    const qr = generateRotatingQr(ticket, event, qrSecret, Date.now());
    return sendJson(res, 200, { ticketId: ticket.id, qr });
  }

  // Cancel Preview
  const cancelPreviewMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/cancel-preview$/);
  if (req.method === 'GET' && cancelPreviewMatch) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(cancelPreviewMatch[1]);
    if (!ticket) return sendError(res, 404, 'Ticket not found', 'TICKET_NOT_FOUND');
    if (ticket.owner_id !== user.id && user.role !== 'admin') {
      return sendError(res, 403, 'You do not own this ticket', 'FORBIDDEN');
    }
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(ticket.event_id);
    return sendJson(res, 200, { evaluation: evaluateCancellation(ticket, event, settings, Date.now()) });
  }

  // Cancel Ticket
  const cancelMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/cancel$/);
  if (req.method === 'POST' && cancelMatch) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(cancelMatch[1]);
    if (!ticket) return sendError(res, 404, 'Ticket not found', 'TICKET_NOT_FOUND');
    if (ticket.owner_id !== user.id && user.role !== 'admin') {
      return sendError(res, 403, 'You do not own this ticket', 'FORBIDDEN');
    }
    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(ticket.event_id);
    const evaluation = evaluateCancellation(ticket, event, settings, Date.now());
    if (!evaluation.eligible) {
      return sendError(res, 400, evaluation.reason, 'CANCELLATION_INELIGIBLE');
    }

    const nowIso = new Date().toISOString();
    let promotedStandby = 0;

    db.exec('BEGIN');
    try {
      db.prepare(
        "UPDATE tickets SET status = 'CANCELLED', cancelled_at = ?, refund_amount = ? WHERE id = ?"
      ).run(nowIso, evaluation.refundAmount, ticket.id);

      db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(
        evaluation.refundAmount,
        ticket.owner_id
      );

      db.prepare('UPDATE ticket_tiers SET available_qty = available_qty + 1 WHERE id = ?').run(ticket.tier_id);

      // If anyone is waiting in sold-out standby waitlist, promote the next person!
      const standbyAdmitted = admitBatch(db, event.id, 'standby', 1);
      promotedStandby = standbyAdmitted.length;

      logAudit(db, user, 'CANCEL_TICKET', 'ticket', ticket.id, {
        refundAmount: evaluation.refundAmount,
        refundPct: evaluation.refundPct,
        appliedRule: evaluation.appliedRule,
        promotedStandby,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    sseHub.broadcast('events_changed', { eventId: event.id });
    if (promotedStandby > 0) {
      sseHub.broadcast('queue_update', { eventId: event.id, ...getQueueSummary(db, event.id), ts: Date.now() });
    }
    const updatedUser = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id));
    return sendJson(res, 200, {
      cancelled: true,
      evaluation,
      promotedStandby,
      user: updatedUser,
    });
  }

  return false;
}
