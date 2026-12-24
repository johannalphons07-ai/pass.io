import crypto from 'node:crypto';

const ADMISSION_WINDOW_MS = 5 * 60 * 1000; // 5 minutes to complete checkout once admitted

export function getEventAvailability(db, eventId) {
  const row = db
    .prepare('SELECT COALESCE(SUM(available_qty), 0) AS total FROM ticket_tiers WHERE event_id = ?')
    .get(eventId);
  return row ? row.total : 0;
}

export function getQueueSummary(db, eventId) {
  const waitingQueue = db
    .prepare("SELECT COUNT(*) AS c FROM waitlist_entries WHERE event_id = ? AND mode = 'queue' AND status = 'WAITING'")
    .get(eventId).c;
  const waitingStandby = db
    .prepare("SELECT COUNT(*) AS c FROM waitlist_entries WHERE event_id = ? AND mode = 'standby' AND status = 'WAITING'")
    .get(eventId).c;
  const admitted = db
    .prepare("SELECT COUNT(*) AS c FROM waitlist_entries WHERE event_id = ? AND status = 'ADMITTED'")
    .get(eventId).c;
  return { waitingQueue, waitingStandby, admitted };
}

export function computeUserQueueState(db, event, userId) {
  const entry = db
    .prepare(
      `SELECT * FROM waitlist_entries
       WHERE event_id = ? AND user_id = ? AND status IN ('WAITING', 'ADMITTED')
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(event.id, userId);

  const summary = getQueueSummary(db, event.id);
  const available = getEventAvailability(db, event.id);

  if (!entry) {
    return {
      inQueue: false,
      entry: null,
      available,
      ...summary,
    };
  }

  if (entry.status === 'ADMITTED') {
    const expiresMs = Date.parse(entry.expires_at);
    const secondsLeft = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
    return {
      inQueue: true,
      status: 'ADMITTED',
      mode: entry.mode,
      position: 0,
      aheadCount: 0,
      etaSeconds: 0,
      reservationToken: entry.reservation_token,
      expiresAt: entry.expires_at,
      secondsToCheckout: secondsLeft,
      available,
      ...summary,
    };
  }

  const aheadCount = db
    .prepare(
      `SELECT COUNT(*) AS c FROM waitlist_entries
       WHERE event_id = ? AND mode = ? AND status = 'WAITING' AND position_seq < ?`
    )
    .get(event.id, entry.mode, entry.position_seq).c;

  const position = aheadCount + 1;
  const totalInMode = entry.mode === 'queue' ? summary.waitingQueue : summary.waitingStandby;
  let etaSeconds = null;

  if (entry.mode === 'queue') {
    const batchSize = Math.max(1, event.queue_batch_size || 2);
    const tickSec = Math.max(2, event.queue_tick_seconds || 8);
    const batchesAhead = Math.ceil(position / batchSize);
    etaSeconds = batchesAhead * tickSec;
  }

  return {
    inQueue: true,
    status: 'WAITING',
    mode: entry.mode,
    entryId: entry.id,
    position,
    aheadCount,
    totalInMode,
    etaSeconds,
    available,
    ...summary,
  };
}

export function joinQueue(db, event, userId) {
  // Check existing active entry
  const existing = db
    .prepare(
      `SELECT * FROM waitlist_entries
       WHERE event_id = ? AND user_id = ? AND status IN ('WAITING', 'ADMITTED')
       LIMIT 1`
    )
    .get(event.id, userId);

  if (existing) {
    return computeUserQueueState(db, event, userId);
  }

  const available = getEventAvailability(db, event.id);
  const mode = available > 0 ? 'queue' : 'standby';

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(position_seq), 0) AS max_seq FROM waitlist_entries WHERE event_id = ?')
    .get(event.id);
  const nextSeq = (maxRow?.max_seq ?? 0) + 1;
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO waitlist_entries (id, event_id, user_id, mode, status, position_seq, created_at)
     VALUES (?, ?, ?, ?, 'WAITING', ?, ?)`
  ).run(`wl_${crypto.randomUUID().slice(0, 12)}`, event.id, userId, mode, nextSeq, nowIso);

  return computeUserQueueState(db, event, userId);
}

export function leaveQueue(db, eventId, userId) {
  db.prepare(
    `UPDATE waitlist_entries
     SET status = 'LEFT'
     WHERE event_id = ? AND user_id = ? AND status IN ('WAITING', 'ADMITTED')`
  ).run(eventId, userId);
}

export function admitBatch(db, eventId, mode = 'queue', count = 2, nowMs = Date.now()) {
  const waiting = db
    .prepare(
      `SELECT * FROM waitlist_entries
       WHERE event_id = ? AND mode = ? AND status = 'WAITING'
       ORDER BY position_seq ASC LIMIT ?`
    )
    .all(eventId, mode, count);

  if (waiting.length === 0) return [];

  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + ADMISSION_WINDOW_MS).toISOString();
  const stmt = db.prepare(
    `UPDATE waitlist_entries
     SET status = 'ADMITTED', reservation_token = ?, admitted_at = ?, expires_at = ?
     WHERE id = ?`
  );

  const admitted = [];
  for (const row of waiting) {
    const token = `qres_${crypto.randomBytes(10).toString('hex')}`;
    stmt.run(token, nowIso, expiresIso, row.id);
    admitted.push({ ...row, status: 'ADMITTED', reservation_token: token, expires_at: expiresIso });
  }
  return admitted;
}

export function expireStaleAdmissions(db, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const res = db
    .prepare(
      `UPDATE waitlist_entries
       SET status = 'EXPIRED'
       WHERE status = 'ADMITTED' AND expires_at IS NOT NULL AND expires_at <= ?`
    )
    .run(nowIso);
  return res.changes;
}

/**
 * Background Fair Queue Ticker: runs periodically, admits batches according to each event's tick interval,
 * and broadcasts SSE updates when anything changes.
 */
export function createQueueTicker(db, sseHub) {
  const lastTickByEvent = new Map();
  let timer = null;

  function tick(nowMs = Date.now()) {
    const expired = expireStaleAdmissions(db, nowMs);
    const activeQueueEvents = db
      .prepare("SELECT * FROM events WHERE queue_enabled = 1 AND status = 'approved'")
      .all();

    let changedEvents = new Set();
    if (expired > 0) {
      for (const ev of activeQueueEvents) changedEvents.add(ev.id);
    }

    for (const ev of activeQueueEvents) {
      const available = getEventAvailability(db, ev.id);
      if (available <= 0) continue;

      const tickMs = Math.max(2000, (ev.queue_tick_seconds || 8) * 1000);
      const last = lastTickByEvent.get(ev.id) ?? 0;
      if (nowMs - last < tickMs) continue;

      lastTickByEvent.set(ev.id, nowMs);
      const admitted = admitBatch(db, ev.id, 'queue', Math.max(1, ev.queue_batch_size || 2), nowMs);
      if (admitted.length > 0) {
        changedEvents.add(ev.id);
      }
    }

    for (const eventId of changedEvents) {
      const summary = getQueueSummary(db, eventId);
      sseHub.broadcast('queue_update', { eventId, ...summary, ts: nowMs });
    }
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => {
        try {
          tick(Date.now());
        } catch (err) {
          console.error('[queue-ticker]', err);
        }
      }, 2000);
      timer.unref?.();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    tick,
  };
}
