import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCurrentUser, logAudit, readJsonBody, requireUser, sendError, sendJson } from '../lib/http.js';
import { ADMIN_OVERRIDES, getPlatformSettings, ORGANIZER_POLICIES } from '../lib/policy.js';
import { computeUserQueueState, getEventAvailability, getQueueSummary } from '../lib/queue.js';
import {
  findSeatTier,
  layoutSeatCount,
  normalizeSeatLayout,
  parseSeatLayout,
  seatLabelsForLayout,
  tierSeatCounts,
} from '../lib/seating.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS_DIR = path.resolve(__dirname, '../../public/uploads');

function parseLineup(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeLineup(input) {
  if (!Array.isArray(input)) return [];
  return input
    .map((item) => ({
      name: String(item?.name || '').trim(),
      role: String(item?.role || 'Performer').trim(),
    }))
    .filter((item) => item.name.length > 0)
    .slice(0, 12);
}

export function enrichEvent(db, event, settings) {
  const tiers = db.prepare('SELECT * FROM ticket_tiers WHERE event_id = ? ORDER BY price ASC').all(event.id);
  const totalAvailable = tiers.reduce((acc, t) => acc + t.available_qty, 0);
  const totalCapacity = tiers.reduce((acc, t) => acc + t.total_qty, 0);
  const resaleCount = db
    .prepare("SELECT COUNT(*) AS c FROM resale_listings WHERE event_id = ? AND status = 'LISTED'")
    .get(event.id).c;
  const minPrice = tiers.length ? Math.min(...tiers.map((t) => t.price)) : 0;
  const queueSummary = getQueueSummary(db, event.id);
  const effectiveResaleCap = Math.min(event.max_resale_markup_pct, settings.globalResaleCapPct);
  const isPast = Date.parse(event.end_time) < Date.now();
  const bookedSeats = db
    .prepare("SELECT seat_label FROM tickets WHERE event_id = ? AND seat_label != '' AND status != 'CANCELLED'")
    .all(event.id)
    .map((r) => r.seat_label);
  const seatLayout = parseSeatLayout(event.seat_layout_json);

  return {
    ...event,
    lineup: parseLineup(event.lineup_json),
    seatLayout,
    seatLayoutSeats: layoutSeatCount(seatLayout),
    bookedSeats,
    resale_enabled: Boolean(event.resale_enabled),
    queue_enabled: Boolean(event.queue_enabled),
    featured: Boolean(event.featured),
    tiers,
    totalAvailable,
    totalCapacity,
    soldCount: Math.max(0, totalCapacity - totalAvailable),
    resaleCount,
    minPrice,
    queueSummary,
    isPast,
    effectiveResaleCap,
    policyInfo: {
      organizer: ORGANIZER_POLICIES[event.cancellation_policy] ?? ORGANIZER_POLICIES.moderate,
      adminOverride: ADMIN_OVERRIDES[event.admin_policy_override] ?? ADMIN_OVERRIDES.none,
    },
  };
}

function normalizeTierDraft(tier, index) {
  const qty = Math.max(1, Math.round(Number(tier?.qty ?? tier?.totalQty) || 50));
  const price = Math.max(100, Math.round(Number(tier?.price) || 1499));
  return {
    key: String(tier?.key || `t${index + 1}`),
    name: String(tier?.name || 'Standard').trim() || `Tier ${index + 1}`,
    price,
    qty,
    perks: String(tier?.perks || '').trim(),
    id: `tier_${crypto.randomUUID().slice(0, 8)}`,
  };
}

function createEventRecord(db, sseHub, user, body, settings) {
  const title = String(body.title || '').trim();
  const category = String(body.category || 'Music').trim();
  const city = String(body.city || 'Mumbai').trim();
  const venue = String(body.venue || '').trim();
  if (!title || !venue) {
    throw Object.assign(new Error('Title and venue are required'), { statusCode: 400, code: 'VALIDATION_ERROR' });
  }

  const startTime = body.startTime ? new Date(body.startTime).toISOString() : new Date(Date.now() + 72 * 3_600_000).toISOString();
  const endTime = body.endTime
    ? new Date(body.endTime).toISOString()
    : new Date(Date.parse(startTime) + 4 * 3_600_000).toISOString();

  const rawTiers =
    Array.isArray(body.tiers) && body.tiers.length > 0
      ? body.tiers
      : [{ name: 'General Admission', price: 1999, qty: 100, perks: 'Standard venue entry' }];
  const tierDrafts = rawTiers.slice(0, 12).map(normalizeTierDraft);

  const layout = normalizeSeatLayout(body.seatLayout ?? null, tierDrafts);
  const seatsByTier = tierSeatCounts(layout);
  for (const tier of tierDrafts) {
    const layoutSeats = seatsByTier.get(tier.id);
    // For seated layouts the section map is the source of truth for capacity.
    if (layoutSeats) {
      tier.qty = layoutSeats;
    } else if (layout.type !== 'none') {
      throw Object.assign(
        new Error(`Tier "${tier.name}" is not linked to any seat section. Add a section for it or remove the tier.`),
        { statusCode: 400, code: 'TIER_WITHOUT_SECTION' }
      );
    }
  }

  const eventId = `evt_${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  const hostId = user.role === 'admin' && body.hostId ? body.hostId : user.id;

  const lineupJson = JSON.stringify(normalizeLineup(body.lineup));
  const layoutJson = JSON.stringify(layout);
  // The legacy column only accepts none/theatre/stadium. Hall is stored as a
  // theatre-family map; the JSON `type` remains the authoritative source.
  const seatLayoutType =
    layout.type === 'none' ? 'none' : layout.type === 'hall' ? 'theatre' : layout.type;

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO events (
        id, host_id, title, subtitle, category, city, venue,
        start_time, end_time, poster_theme, poster_url, venue_address,
        language, age_limit, duration_text, lineup_json, seat_layout_type, seat_layout_json, description,
        cancellation_policy, admin_policy_override, resale_enabled,
        max_resale_markup_pct, queue_enabled, queue_batch_size, queue_tick_seconds,
        status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?)
    `).run(
      eventId,
      hostId,
      title,
      String(body.subtitle || 'Live Experience').trim(),
      category,
      city,
      venue,
      startTime,
      endTime,
      body.posterTheme || 'aurora',
      String(body.posterUrl || '').trim(),
      String(body.venueAddress || '').trim(),
      String(body.language || 'English / Hindi').trim(),
      String(body.ageLimit || '16+ yrs').trim(),
      String(body.durationText || '3 hrs').trim(),
      lineupJson,
      seatLayoutType,
      layoutJson,
      String(body.description || 'Curated pass.io event with 30s dynamic QR tickets.').trim(),
      ['flexible', 'moderate', 'strict', 'non_refundable'].includes(body.cancellationPolicy)
        ? body.cancellationPolicy
        : 'moderate',
      user.role === 'admin' && ['none', 'force_full_refund', 'force_no_refund', 'min_50_refund'].includes(body.adminPolicyOverride)
        ? body.adminPolicyOverride
        : 'none',
      body.resaleEnabled === false ? 0 : 1,
      Math.min(200, Math.max(100, Number(body.maxResaleMarkupPct) || 110)),
      body.queueEnabled ? 1 : 0,
      Math.max(1, Number(body.queueBatchSize) || 2),
      Math.max(3, Number(body.queueTickSeconds) || 6),
      nowIso
    );

    const tierStmt = db.prepare(
      'INSERT INTO ticket_tiers (id, event_id, name, price, total_qty, available_qty, perks) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const tier of tierDrafts) {
      tierStmt.run(tier.id, eventId, tier.name, tier.price, tier.qty, tier.qty, tier.perks);
    }

    logAudit(db, user, 'CREATE_EVENT', 'event', eventId, {
      title,
      city,
      queueEnabled: Boolean(body.queueEnabled),
      layoutType: layout.type,
      layoutSections: layout.sections.length,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const created = db
    .prepare('SELECT e.*, u.name AS host_name FROM events e JOIN users u ON u.id = e.host_id WHERE e.id = ?')
    .get(eventId);
  sseHub.broadcast('events_changed', { eventId });
  return enrichEvent(db, created, settings);
}

function updateEventRecord(db, sseHub, user, event, body, settings) {
  const updates = [];
  const params = [];

  if (body.title !== undefined && String(body.title).trim()) {
    updates.push('title = ?');
    params.push(String(body.title).trim());
  }
  if (body.subtitle !== undefined) {
    updates.push('subtitle = ?');
    params.push(String(body.subtitle).trim());
  }
  if (body.category !== undefined && String(body.category).trim()) {
    updates.push('category = ?');
    params.push(String(body.category).trim());
  }
  if (body.city !== undefined && String(body.city).trim()) {
    updates.push('city = ?');
    params.push(String(body.city).trim());
  }
  if (body.venue !== undefined && String(body.venue).trim()) {
    updates.push('venue = ?');
    params.push(String(body.venue).trim());
  }
  if (body.description !== undefined) {
    updates.push('description = ?');
    params.push(String(body.description).trim());
  }
  if (body.posterTheme !== undefined) {
    updates.push('poster_theme = ?');
    params.push(String(body.posterTheme).trim());
  }
  if (body.posterUrl !== undefined) {
    updates.push('poster_url = ?');
    params.push(String(body.posterUrl).trim());
  }
  if (body.venueAddress !== undefined) {
    updates.push('venue_address = ?');
    params.push(String(body.venueAddress).trim());
  }
  if (body.language !== undefined) {
    updates.push('language = ?');
    params.push(String(body.language).trim());
  }
  if (body.ageLimit !== undefined) {
    updates.push('age_limit = ?');
    params.push(String(body.ageLimit).trim());
  }
  if (body.durationText !== undefined) {
    updates.push('duration_text = ?');
    params.push(String(body.durationText).trim());
  }
  if (Array.isArray(body.lineup)) {
    updates.push('lineup_json = ?');
    params.push(JSON.stringify(normalizeLineup(body.lineup)));
  }
  // Legacy clients may still patch just the old type column. When a full
  // seatLayout is supplied it owns seat_layout_type in the layout block below.
  if (body.seatLayout === undefined && ['none', 'theatre', 'stadium'].includes(body.seatLayoutType)) {
    updates.push('seat_layout_type = ?');
    params.push(body.seatLayoutType);
  }
  if (body.startTime) {
    updates.push('start_time = ?');
    params.push(new Date(body.startTime).toISOString());
  }
  if (body.endTime) {
    updates.push('end_time = ?');
    params.push(new Date(body.endTime).toISOString());
  }
  if (typeof body.queueEnabled === 'boolean') {
    updates.push('queue_enabled = ?');
    params.push(body.queueEnabled ? 1 : 0);
  }
  if (body.queueBatchSize !== undefined) {
    updates.push('queue_batch_size = ?');
    params.push(Math.max(1, Math.min(50, Number(body.queueBatchSize) || 2)));
  }
  if (body.queueTickSeconds !== undefined) {
    updates.push('queue_tick_seconds = ?');
    params.push(Math.max(3, Math.min(60, Number(body.queueTickSeconds) || 6)));
  }
  if (typeof body.resaleEnabled === 'boolean') {
    updates.push('resale_enabled = ?');
    params.push(body.resaleEnabled ? 1 : 0);
  }
  if (body.maxResaleMarkupPct !== undefined) {
    updates.push('max_resale_markup_pct = ?');
    params.push(Math.max(100, Math.min(200, Number(body.maxResaleMarkupPct) || 110)));
  }
  if (['flexible', 'moderate', 'strict', 'non_refundable'].includes(body.cancellationPolicy)) {
    updates.push('cancellation_policy = ?');
    params.push(body.cancellationPolicy);
  }

  // Admin-only fields
  if (user.role === 'admin') {
    if (['approved', 'pending', 'suspended', 'cancelled'].includes(body.status)) {
      updates.push('status = ?');
      params.push(body.status);
    }
    if (['none', 'force_full_refund', 'force_no_refund', 'min_50_refund'].includes(body.adminPolicyOverride)) {
      updates.push('admin_policy_override = ?');
      params.push(body.adminPolicyOverride);
    }
    if (typeof body.featured === 'boolean') {
      updates.push('featured = ?');
      params.push(body.featured ? 1 : 0);
    }
  }

  let autoRefundedCount = 0;
  db.exec('BEGIN');
  try {
    // Tier edits / additions. New tiers get a temporary client key so seat
    // sections saved in the same request can reference them before insert.
    const tierKeyToId = new Map();
    if (Array.isArray(body.tierUpdates)) {
      for (const tu of body.tierUpdates) {
        if (tu.id) {
          const existing = db.prepare('SELECT * FROM ticket_tiers WHERE id = ? AND event_id = ?').get(tu.id, event.id);
          if (existing) {
            const sold = existing.total_qty - existing.available_qty;
            const nextTotal = tu.totalQty !== undefined ? Math.max(sold, Math.round(Number(tu.totalQty))) : existing.total_qty;
            const nextAvail = nextTotal - sold;
            const nextPrice = tu.price !== undefined ? Math.max(100, Math.round(Number(tu.price))) : existing.price;
            const nextName = tu.name !== undefined ? String(tu.name).trim() || existing.name : existing.name;
            const nextPerks = tu.perks !== undefined ? String(tu.perks).trim() : existing.perks;
            db.prepare(
              'UPDATE ticket_tiers SET name = ?, price = ?, total_qty = ?, available_qty = ?, perks = ? WHERE id = ?'
            ).run(nextName, nextPrice, nextTotal, nextAvail, nextPerks, existing.id);
            tierKeyToId.set(existing.id, existing.id);
            if (tu.key) tierKeyToId.set(String(tu.key), existing.id);
          }
        } else if (tu.name) {
          const newId = `tier_${crypto.randomUUID().slice(0, 8)}`;
          const qty = Math.max(1, Math.round(Number(tu.qty ?? tu.totalQty) || 50));
          const price = Math.max(100, Math.round(Number(tu.price) || 1499));
          db.prepare(
            'INSERT INTO ticket_tiers (id, event_id, name, price, total_qty, available_qty, perks) VALUES (?, ?, ?, ?, ?, ?, ?)'
          ).run(newId, event.id, String(tu.name).trim(), price, qty, qty, String(tu.perks || '').trim());
          tierKeyToId.set(String(tu.key || newId), newId);
          tierKeyToId.set(newId, newId);
        }
      }
    }

    // Optional custom seat layout. The section map is authoritative for the
    // capacity of every tier it covers.
    if (body.seatLayout !== undefined) {
      const tierRows = db
        .prepare('SELECT * FROM ticket_tiers WHERE event_id = ? ORDER BY price ASC')
        .all(event.id);
      const layoutTiers = tierRows.map((tier) => ({ ...tier, key: tier.id }));
      for (const [key, id] of tierKeyToId) {
        const row = tierRows.find((tier) => tier.id === id);
        if (row) layoutTiers.push({ ...row, key });
      }

      const layout = normalizeSeatLayout(body.seatLayout, layoutTiers);
      const bookedTicketSeats = db
        .prepare(
          "SELECT seat_label, tier_id FROM tickets WHERE event_id = ? AND seat_label != '' AND status != 'CANCELLED'"
        )
        .all(event.id);

      if (layout.type === 'none' && bookedTicketSeats.length > 0) {
        throw Object.assign(
          new Error('Cannot remove the seat map while seats are already sold. Cancel/refund those passes first.'),
          { statusCode: 400, code: 'SEAT_LAYOUT_CONFLICT' }
        );
      }

      if (layout.type !== 'none') {
        const allowed = seatLabelsForLayout(layout);
        const orphaned = bookedTicketSeats
          .map((ticket) => ticket.seat_label)
          .filter((label) => !allowed.has(label));
        if (orphaned.length > 0) {
          throw Object.assign(
            new Error(
              `Cannot change the seat map: seat(s) ${orphaned.slice(0, 6).join(', ')}${orphaned.length > 6 ? '…' : ''} are already sold and are not in the new layout.`
            ),
            { statusCode: 400, code: 'SEAT_LAYOUT_CONFLICT' }
          );
        }

        const recategorized = bookedTicketSeats.filter(
          (ticket) =>
            allowed.has(ticket.seat_label) && findSeatTier(layout, ticket.seat_label) !== ticket.tier_id
        );
        if (recategorized.length > 0) {
          throw Object.assign(
            new Error(
              `Cannot move sold seat(s) to a different tier: ${recategorized.slice(0, 6).map((t) => t.seat_label).join(', ')}${recategorized.length > 6 ? '…' : ''}.`
            ),
            { statusCode: 400, code: 'SEAT_CATEGORY_CONFLICT' }
          );
        }

        const counts = tierSeatCounts(layout);
        for (const row of tierRows) {
          if (!counts.has(row.id)) {
            throw Object.assign(
              new Error(`Tier "${row.name}" is not linked to any seat section. Add a section for it or remove the tier.`)
            , { statusCode: 400, code: 'TIER_WITHOUT_SECTION' });
          }
        }
        for (const [tierId, layoutSeats] of counts) {
          const row = tierRows.find((tier) => tier.id === tierId);
          if (!row) continue;
          const sold = row.total_qty - row.available_qty;
          if (layoutSeats < sold) {
            throw Object.assign(
              new Error(`Tier "${row.name}" has ${sold} sold seats but the new layout only defines ${layoutSeats}.`)
            , { statusCode: 400, code: 'SEAT_LAYOUT_CONFLICT' });
          }
          db.prepare('UPDATE ticket_tiers SET total_qty = ?, available_qty = ? WHERE id = ?').run(
            layoutSeats,
            layoutSeats - sold,
            tierId
          );
        }
      }

      updates.push('seat_layout_json = ?');
      params.push(JSON.stringify(layout));
      updates.push('seat_layout_type = ?');
      params.push(layout.type === 'none' ? 'none' : layout.type === 'hall' ? 'theatre' : layout.type);
    }

    if (updates.length > 0) {
      params.push(event.id);
      db.prepare(`UPDATE events SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }

    if (user.role === 'admin' && body.status === 'cancelled' && event.status !== 'cancelled') {
      const nowIso = new Date().toISOString();
      const activeTickets = db
        .prepare("SELECT * FROM tickets WHERE event_id = ? AND status IN ('ACTIVE', 'RESALE_LISTED')")
        .all(event.id);

      for (const t of activeTickets) {
        db.prepare("UPDATE tickets SET status = 'CANCELLED', cancelled_at = ?, refund_amount = ? WHERE id = ?").run(
          nowIso,
          t.purchase_price,
          t.id
        );
        db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(
          t.purchase_price,
          t.owner_id
        );
        autoRefundedCount++;
      }
      db.prepare("UPDATE resale_listings SET status = 'CANCELLED' WHERE event_id = ? AND status = 'LISTED'").run(
        event.id
      );
    }

    logAudit(db, user, user.role === 'admin' ? 'ADMIN_UPDATE_EVENT' : 'HOST_UPDATE_EVENT', 'event', event.id, {
      ...body,
      autoRefundedCount,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = db
    .prepare('SELECT e.*, u.name AS host_name FROM events e JOIN users u ON u.id = e.host_id WHERE e.id = ?')
    .get(event.id);
  sseHub.broadcast('events_changed', { eventId: event.id });
  return { event: enrichEvent(db, updated, settings), autoRefundedCount };
}

function deleteEventRecord(db, sseHub, user, event) {
  let refundedCount = 0;
  db.exec('BEGIN');
  try {
    const activeTickets = db
      .prepare("SELECT * FROM tickets WHERE event_id = ? AND status IN ('ACTIVE', 'RESALE_LISTED')")
      .all(event.id);

    for (const t of activeTickets) {
      db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(t.purchase_price, t.owner_id);
      refundedCount++;
    }

    db.prepare('DELETE FROM resale_listings WHERE event_id = ?').run(event.id);
    db.prepare('DELETE FROM tickets WHERE event_id = ?').run(event.id);
    db.prepare('DELETE FROM waitlist_entries WHERE event_id = ?').run(event.id);
    db.prepare('DELETE FROM ticket_tiers WHERE event_id = ?').run(event.id);
    db.prepare('DELETE FROM events WHERE id = ?').run(event.id);

    logAudit(db, user, 'DELETE_EVENT', 'event', event.id, { title: event.title, refundedCount });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  sseHub.broadcast('events_changed', { eventId: event.id, deleted: true });
  return { deleted: true, refundedCount };
}

export async function handleEventRoutes(req, res, pathname, url, { db, sseHub }) {
  const settings = getPlatformSettings(db);

  if (req.method === 'GET' && pathname === '/api/events') {
    const category = url.searchParams.get('category');
    const city = url.searchParams.get('city');
    const q = url.searchParams.get('q')?.trim().toLowerCase();
    const includeAll = url.searchParams.get('includeAll') === 'true';
    if (includeAll) {
      const viewer = getCurrentUser(db, req);
      if (!viewer || viewer.role !== 'admin') {
        return sendError(res, 403, 'Admin role required to list non-public events', 'FORBIDDEN');
      }
    }

    let sql = 'SELECT e.*, u.name AS host_name FROM events e JOIN users u ON u.id = e.host_id WHERE 1=1';
    const params = [];
    if (!includeAll) {
      sql += " AND e.status = 'approved'";
    }
    if (category && category !== 'All') {
      sql += ' AND e.category = ?';
      params.push(category);
    }
    if (city && city !== 'All') {
      sql += ' AND e.city = ?';
      params.push(city);
    }
    sql += ' ORDER BY e.start_time ASC';

    let events = db.prepare(sql).all(...params);
    if (q) {
      events = events.filter(
        (e) =>
          e.title.toLowerCase().includes(q) ||
          e.subtitle.toLowerCase().includes(q) ||
          e.venue.toLowerCase().includes(q) ||
          e.city.toLowerCase().includes(q)
      );
    }

    return sendJson(res, 200, {
      events: events.map((e) => enrichEvent(db, e, settings)),
      settings,
    });
  }

  const eventMatch = pathname.match(/^\/api\/events\/([^/]+)$/);
  if (req.method === 'GET' && eventMatch) {
    const eventId = eventMatch[1];
    const event = db
      .prepare('SELECT e.*, u.name AS host_name FROM events e JOIN users u ON u.id = e.host_id WHERE e.id = ?')
      .get(eventId);
    if (!event) return sendError(res, 404, 'Event not found', 'EVENT_NOT_FOUND');

    const user = getCurrentUser(db, req);
    const queueState = user
      ? computeUserQueueState(db, event, user.id)
      : { inQueue: false, available: getEventAvailability(db, event.id), ...getQueueSummary(db, event.id) };
    return sendJson(res, 200, {
      event: enrichEvent(db, event, settings),
      queueState,
      settings,
    });
  }

  // Upload poster image (Host or Admin)
  if (req.method === 'POST' && pathname === '/api/uploads') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    if (user.role !== 'host' && user.role !== 'admin') {
      return sendError(res, 403, 'Host or Admin role required to upload event images', 'FORBIDDEN');
    }
    const body = await readJsonBody(req, 5_242_880); // up to 5 MB JSON payload
    const dataUrl = String(body.dataUrl || '');
    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      return sendError(res, 400, 'Unsupported image format. Use PNG, JPG, WEBP, or GIF.', 'INVALID_IMAGE');
    }
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length > 3_500_000) {
      return sendError(res, 400, 'Image exceeds 3.5 MB size limit.', 'IMAGE_TOO_LARGE');
    }
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const fileName = `img_${crypto.randomUUID().slice(0, 12)}.${ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, fileName), buf);
    return sendJson(res, 201, { url: `/uploads/${fileName}` });
  }

  // Create event (Host for their own studio, Admin for any scope)
  if (req.method === 'POST' && (pathname === '/api/host/events' || pathname === '/api/admin/events')) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    if (pathname === '/api/admin/events' && user.role !== 'admin') {
      return sendError(res, 403, 'Admin role required', 'FORBIDDEN');
    }
    if (user.role !== 'host' && user.role !== 'admin') {
      return sendError(res, 403, 'Host or Admin role required', 'FORBIDDEN');
    }
    const body = await readJsonBody(req);
    const created = createEventRecord(db, sseHub, user, body, settings);
    return sendJson(res, 201, { event: created });
  }

  // Edit event (Host for own, Admin for any)
  const editMatch = pathname.match(/^\/api\/(host|admin)\/events\/([^/]+)$/);
  if (req.method === 'PATCH' && editMatch) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const scope = editMatch[1];
    const eventId = editMatch[2];
    if (scope === 'admin' && user.role !== 'admin') {
      return sendError(res, 403, 'Admin role required', 'FORBIDDEN');
    }
    if (scope === 'host' && user.role !== 'host' && user.role !== 'admin') {
      return sendError(res, 403, 'Host or Admin role required', 'FORBIDDEN');
    }

    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
    if (!event) return sendError(res, 404, 'Event not found', 'EVENT_NOT_FOUND');
    if (user.role !== 'admin' && event.host_id !== user.id) {
      return sendError(res, 403, 'You can only manage your own events', 'FORBIDDEN');
    }

    const body = await readJsonBody(req);
    const result = updateEventRecord(db, sseHub, user, event, body, settings);
    return sendJson(res, 200, result);
  }

  // Delete event (Host for own, Admin for any)
  const delMatch = pathname.match(/^\/api\/(host|admin)\/events\/([^/]+)$/);
  if (req.method === 'DELETE' && delMatch) {
    const user = requireUser(db, req, res);
    if (!user) return true;
    const scope = delMatch[1];
    const eventId = delMatch[2];
    if (scope === 'admin' && user.role !== 'admin') {
      return sendError(res, 403, 'Admin role required', 'FORBIDDEN');
    }
    if (scope === 'host' && user.role !== 'host' && user.role !== 'admin') {
      return sendError(res, 403, 'Host or Admin role required', 'FORBIDDEN');
    }

    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
    if (!event) return sendError(res, 404, 'Event not found', 'EVENT_NOT_FOUND');
    if (user.role !== 'admin' && event.host_id !== user.id) {
      return sendError(res, 403, 'You can only delete your own events', 'FORBIDDEN');
    }

    const resDel = deleteEventRecord(db, sseHub, user, event);
    return sendJson(res, 200, resDel);
  }

  // Admin: Global platform settings
  if (req.method === 'PATCH' && pathname === '/api/admin/settings') {
    const user = requireUser(db, req, res);
    if (!user) return true;
    if (user.role !== 'admin') {
      return sendError(res, 403, 'Admin role required', 'FORBIDDEN');
    }

    const body = await readJsonBody(req);
    const nowIso = new Date().toISOString();
    const upsert = db.prepare(
      'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    );

    if (body.globalResaleCapPct !== undefined) {
      upsert.run('global_resale_cap_pct', String(Math.max(100, Math.min(200, Number(body.globalResaleCapPct) || 115))), nowIso);
    }
    if (body.resaleFeePct !== undefined) {
      upsert.run('resale_fee_pct', String(Math.max(0, Math.min(25, Number(body.resaleFeePct) || 5))), nowIso);
    }
    if (body.adminMinRefundPct !== undefined) {
      upsert.run('admin_min_refund_pct', String(Math.max(0, Math.min(100, Number(body.adminMinRefundPct) || 0))), nowIso);
    }
    if (typeof body.cancellationsFrozen === 'boolean') {
      upsert.run('cancellations_frozen', body.cancellationsFrozen ? 'true' : 'false', nowIso);
    }

    logAudit(db, user, 'ADMIN_UPDATE_SETTINGS', 'platform', 'global', body);
    return sendJson(res, 200, { settings: getPlatformSettings(db) });
  }

  return false;
}
