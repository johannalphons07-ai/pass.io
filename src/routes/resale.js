import crypto from 'node:crypto';
import { logAudit, readJsonBody, requireUser, sanitizeUser, sendError, sendJson } from '../lib/http.js';
import { evaluateResaleBounds, getPlatformSettings } from '../lib/policy.js';

export async function handleResaleRoutes(req, res, pathname, { db, sseHub }) {
  const settings = getPlatformSettings(db);

  // List verified resale marketplace
  if (req.method === 'GET' && pathname === '/api/resale') {
    const listings = db
      .prepare(
        `SELECT rl.*,
                e.title AS event_title, e.subtitle AS event_subtitle, e.category, e.city, e.venue,
                e.start_time, e.end_time, e.poster_theme, e.poster_url, e.max_resale_markup_pct,
                t.seat_label,
                tt.name AS tier_name, tt.perks AS tier_perks,
                u.name AS seller_name
         FROM resale_listings rl
         JOIN events e ON e.id = rl.event_id
         JOIN tickets t ON t.id = rl.ticket_id
         JOIN ticket_tiers tt ON tt.id = t.tier_id
         JOIN users u ON u.id = rl.seller_id
         WHERE rl.status = 'LISTED' AND e.status = 'approved'
         ORDER BY rl.created_at DESC`
      )
      .all();

    return sendJson(res, 200, { listings, settings });
  }

  // List a ticket for verified resale
  const listMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/resale$/);
  if (req.method === 'POST' && listMatch) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(listMatch[1]);
    if (!ticket) return sendError(res, 404, 'Ticket not found', 'TICKET_NOT_FOUND');
    if (ticket.owner_id !== user.id) return sendError(res, 403, 'You do not own this ticket', 'FORBIDDEN');

    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(ticket.event_id);
    const bounds = evaluateResaleBounds(ticket, event, settings);
    if (!bounds.allowed) return sendError(res, 400, bounds.reason, 'RESALE_NOT_ALLOWED');

    const body = await readJsonBody(req);
    const askingPrice = Math.round(Number(body.askingPrice));
    if (!Number.isFinite(askingPrice) || askingPrice < bounds.minPrice || askingPrice > bounds.maxPrice) {
      return sendError(
        res,
        400,
        `Asking price must be between ₹${bounds.minPrice} and ₹${bounds.maxPrice} (cap ${bounds.effectiveCapPct}%).`,
        'INVALID_PRICE'
      );
    }

    const platformFee = Math.round((askingPrice * bounds.feePct) / 100);
    const listingId = `rsl_${crypto.randomBytes(6).toString('hex')}`;
    const nowIso = new Date().toISOString();

    db.exec('BEGIN');
    try {
      db.prepare("UPDATE tickets SET status = 'RESALE_LISTED' WHERE id = ? AND status = 'ACTIVE'").run(ticket.id);
      db.prepare(
        `INSERT INTO resale_listings (
          id, ticket_id, event_id, seller_id, asking_price, original_price, platform_fee, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'LISTED', ?)`
      ).run(listingId, ticket.id, event.id, user.id, askingPrice, ticket.purchase_price, platformFee, nowIso);
      logAudit(db, user, 'RESALE_LIST', 'resale_listing', listingId, { ticketId: ticket.id, askingPrice });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    sseHub.broadcast('resale_changed', { eventId: event.id, listingId });
    return sendJson(res, 201, { listingId, askingPrice, platformFee });
  }

  // Delist a resale listing
  const cancelMatch = pathname.match(/^\/api\/resale\/([^/]+)\/cancel$/);
  if (req.method === 'POST' && cancelMatch) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const listing = db.prepare('SELECT * FROM resale_listings WHERE id = ?').get(cancelMatch[1]);
    if (!listing) return sendError(res, 404, 'Listing not found', 'LISTING_NOT_FOUND');
    if (listing.seller_id !== user.id && user.role !== 'admin') {
      return sendError(res, 403, 'Not authorized to delist this ticket', 'FORBIDDEN');
    }
    if (listing.status !== 'LISTED') {
      return sendError(res, 400, 'Listing is no longer active', 'LISTING_INACTIVE');
    }

    db.exec('BEGIN');
    try {
      db.prepare("UPDATE resale_listings SET status = 'CANCELLED' WHERE id = ?").run(listing.id);
      db.prepare("UPDATE tickets SET status = 'ACTIVE' WHERE id = ? AND status = 'RESALE_LISTED'").run(
        listing.ticket_id
      );
      logAudit(db, user, 'RESALE_DELIST', 'resale_listing', listing.id, { ticketId: listing.ticket_id });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    sseHub.broadcast('resale_changed', { eventId: listing.event_id, listingId: listing.id });
    return sendJson(res, 200, { delisted: true });
  }

  // Buy a verified resale ticket
  const buyMatch = pathname.match(/^\/api\/resale\/([^/]+)\/buy$/);
  if (req.method === 'POST' && buyMatch) {
    const buyer = requireUser(db, req, res);
    if (!buyer) return true;
    const listingId = buyMatch[1];
    const body = await readJsonBody(req);
    const paymentMethod = body.paymentMethod || 'wallet';
    const useDemoGateway = ['upi', 'card', 'netbanking', 'demo'].includes(paymentMethod);

    db.exec('BEGIN');
    let listing;
    let newSecret;
    try {
      listing = db.prepare('SELECT * FROM resale_listings WHERE id = ?').get(listingId);
      if (!listing || listing.status !== 'LISTED') {
        db.exec('ROLLBACK');
        return sendError(res, 409, 'This resale ticket is no longer available.', 'LISTING_UNAVAILABLE');
      }
      if (listing.seller_id === buyer.id) {
        db.exec('ROLLBACK');
        return sendError(res, 400, 'You cannot buy your own resale listing.', 'SELF_BUY');
      }

      const listingEvent = db
        .prepare('SELECT status, end_time FROM events WHERE id = ?')
        .get(listing.event_id);
      if (
        !listingEvent ||
        listingEvent.status !== 'approved' ||
        Date.parse(listingEvent.end_time) < Date.now()
      ) {
        db.exec('ROLLBACK');
        return sendError(res, 409, 'This event is no longer accepting resale purchases.', 'EVENT_INACTIVE');
      }

      if (!useDemoGateway) {
        const freshBuyer = db.prepare('SELECT * FROM users WHERE id = ?').get(buyer.id);
        if (freshBuyer.wallet_balance < listing.asking_price) {
          db.exec('ROLLBACK');
          return sendError(
            res,
            402,
            `Insufficient wallet balance (need ₹${listing.asking_price}, have ₹${freshBuyer.wallet_balance}).`,
            'INSUFFICIENT_FUNDS'
          );
        }
        db.prepare('UPDATE users SET wallet_balance = wallet_balance - ? WHERE id = ?').run(
          listing.asking_price,
          buyer.id
        );
      }

      const sellerPayout = Math.max(0, listing.asking_price - listing.platform_fee);
      const nowIso = new Date().toISOString();
      newSecret = crypto.randomBytes(16).toString('hex');

      db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(
        sellerPayout,
        listing.seller_id
      );

      db.prepare(
        `UPDATE tickets
         SET owner_id = ?, purchase_price = ?, qr_secret = ?, transfer_version = transfer_version + 1, status = 'ACTIVE'
         WHERE id = ?`
      ).run(buyer.id, listing.asking_price, newSecret, listing.ticket_id);

      db.prepare(
        "UPDATE resale_listings SET status = 'SOLD', buyer_id = ?, sold_at = ? WHERE id = ?"
      ).run(buyer.id, nowIso, listing.id);

      logAudit(db, buyer, 'RESALE_PURCHASE', 'resale_listing', listing.id, {
        ticketId: listing.ticket_id,
        sellerId: listing.seller_id,
        price: listing.asking_price,
        fee: listing.platform_fee,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    sseHub.broadcast('resale_changed', { eventId: listing.event_id, listingId: listing.id });
    const updatedUser = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(buyer.id));
    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(listing.ticket_id);
    return sendJson(res, 200, { purchased: true, ticket, user: updatedUser });
  }

  return false;
}
