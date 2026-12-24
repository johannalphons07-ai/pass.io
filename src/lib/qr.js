import crypto from 'node:crypto';

export const QR_WINDOW_MS = 30_000;
const GRACE_MS = 2_000;

/**
 * Compute whether a ticket is effectively expired based on status or event end_time.
 */
export function isTicketExpired(ticket, event, nowMs = Date.now()) {
  if (ticket.status === 'EXPIRED') return true;
  if (!event) return false;
  const endMs = Date.parse(event.end_time);
  return Number.isFinite(endMs) && nowMs > endMs;
}

/**
 * Generate a signed 30-second rotating QR payload for an active ticket.
 */
export function generateRotatingQr(ticket, event, serverSecret, nowMs = Date.now()) {
  const expired = isTicketExpired(ticket, event, nowMs);
  const slot = Math.floor(nowMs / QR_WINDOW_MS);
  const slotStartMs = slot * QR_WINDOW_MS;
  const slotEndMs = slotStartMs + QR_WINDOW_MS;
  const secondsRemaining = Math.max(0, Math.ceil((slotEndMs - nowMs) / 1000));

  if (expired || ticket.status !== 'ACTIVE') {
    return {
      active: false,
      status: expired && ticket.status === 'ACTIVE' ? 'EXPIRED' : ticket.status,
      slot,
      slotEndMs,
      secondsRemaining: 0,
      payload: null,
    };
  }

  const sig = signSlot(ticket.id, ticket.qr_secret, ticket.transfer_version, slot, serverSecret);
  return {
    active: true,
    status: 'ACTIVE',
    slot,
    slotStartMs,
    slotEndMs,
    secondsRemaining,
    payload: `DT1:${ticket.id}:${slot}:${sig}`,
  };
}

/**
 * Verify a scanned rotating QR payload against ticket state and 30s time window.
 */
export function verifyRotatingQr(payload, ticket, event, serverSecret, nowMs = Date.now()) {
  if (typeof payload !== 'string' || !payload.startsWith('DT1:')) {
    return { valid: false, code: 'MALFORMED_QR', reason: 'Unrecognized pass.io QR format.' };
  }

  const parts = payload.trim().split(':');
  if (parts.length !== 4) {
    return { valid: false, code: 'MALFORMED_QR', reason: 'Malformed QR payload structure.' };
  }

  const [, ticketId, slotStr, providedSig] = parts;
  const slot = Number(slotStr);
  if (!ticketId || !Number.isInteger(slot) || slot < 0 || !providedSig) {
    return { valid: false, code: 'MALFORMED_QR', reason: 'Invalid QR slot or ticket reference.' };
  }

  if (!ticket || ticket.id !== ticketId) {
    return { valid: false, code: 'TICKET_NOT_FOUND', reason: 'Ticket does not exist.' };
  }

  if (ticket.status === 'CANCELLED') {
    return { valid: false, code: 'TICKET_CANCELLED', reason: 'This ticket has been cancelled and refunded.' };
  }
  if (ticket.status === 'RESALE_LISTED') {
    return { valid: false, code: 'TICKET_ON_RESALE', reason: 'Ticket is currently listed on Verified Resale and locked for entry.' };
  }
  if (ticket.status === 'CHECKED_IN') {
    return { valid: false, code: 'ALREADY_CHECKED_IN', reason: `Ticket already checked in at ${ticket.checked_in_at}.` };
  }
  if (isTicketExpired(ticket, event, nowMs)) {
    return { valid: false, code: 'EVENT_EXPIRED', reason: 'Event has ended; this ticket is expired.' };
  }
  if (ticket.status !== 'ACTIVE') {
    return { valid: false, code: 'TICKET_INACTIVE', reason: `Ticket status is ${ticket.status}.` };
  }

  const currentSlot = Math.floor(nowMs / QR_WINDOW_MS);
  const msIntoCurrentSlot = nowMs - currentSlot * QR_WINDOW_MS;

  // Check signature validity across current slot (and brief 2s rollover grace for previous slot)
  const expectedCurrent = signSlot(ticket.id, ticket.qr_secret, ticket.transfer_version, currentSlot, serverSecret);
  const expectedPrev = signSlot(ticket.id, ticket.qr_secret, ticket.transfer_version, currentSlot - 1, serverSecret);

  if (slot === currentSlot && timingSafeMatch(providedSig, expectedCurrent)) {
    return {
      valid: true,
      code: 'VALID',
      reason: 'Live 30s cryptographic pass verified.',
      slot,
      secondsRemaining: Math.max(0, Math.ceil(((currentSlot + 1) * QR_WINDOW_MS - nowMs) / 1000)),
    };
  }

  if (slot === currentSlot - 1 && msIntoCurrentSlot <= GRACE_MS && timingSafeMatch(providedSig, expectedPrev)) {
    return {
      valid: true,
      code: 'VALID_ROLLOVER',
      reason: 'Live cryptographic pass verified within 2s rollover grace.',
      slot,
      secondsRemaining: 0,
    };
  }

  // Distinguish expired authentic signature vs tampered/transferred token
  const expectedForProvidedSlot = signSlot(
    ticket.id,
    ticket.qr_secret,
    ticket.transfer_version,
    slot,
    serverSecret
  );
  if (slot < currentSlot && timingSafeMatch(providedSig, expectedForProvidedSlot)) {
    const ageSec = Math.round((nowMs - (slot + 1) * QR_WINDOW_MS) / 1000);
    return {
      valid: false,
      code: 'QR_EXPIRED',
      reason: `30s dynamic QR code expired ${Math.max(1, ageSec)}s ago. Ask attendee to refresh.`,
    };
  }

  return {
    valid: false,
    code: 'INVALID_SIGNATURE',
    reason: 'QR signature mismatch (tampered or invalidated after resale transfer).',
  };
}

function signSlot(ticketId, qrSecret, transferVersion, slot, serverSecret) {
  return crypto
    .createHmac('sha256', `${serverSecret}:${qrSecret}`)
    .update(`${ticketId}:v${transferVersion}:s${slot}`)
    .digest('base64url')
    .slice(0, 22);
}

function timingSafeMatch(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
