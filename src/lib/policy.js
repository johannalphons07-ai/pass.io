export const ORGANIZER_POLICIES = {
  flexible: {
    label: 'Flexible (Organizer)',
    summary: '100% refund up to 24h before event; 50% within 24h.',
  },
  moderate: {
    label: 'Moderate (Organizer)',
    summary: '75% refund up to 48h before event; 25% up to 12h before; 0% after.',
  },
  strict: {
    label: 'Strict (Organizer)',
    summary: '50% refund up to 72h before event; non-refundable within 72h.',
  },
  non_refundable: {
    label: 'Non-Refundable (Organizer)',
    summary: 'No cancellations permitted unless overridden by Admin.',
  },
};

export const ADMIN_OVERRIDES = {
  none: { label: 'Follow Organizer Terms', summary: 'No admin override applied.' },
  force_full_refund: { label: 'Admin 100% Refund Mandate', summary: 'Admin guarantees 100% refund up to event start.' },
  min_50_refund: { label: 'Admin 50% Minimum Floor', summary: 'Admin enforces at least 50% refund before event start.' },
  force_no_refund: { label: 'Admin No-Refund Lock', summary: 'Admin locked cancellations (0% refund).' },
};

/**
 * Load platform settings as a typed object.
 */
export function getPlatformSettings(db) {
  const rows = db.prepare('SELECT key, value FROM platform_settings').all();
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    globalResaleCapPct: Number(map.global_resale_cap_pct ?? 115),
    resaleFeePct: Number(map.resale_fee_pct ?? 5),
    adminMinRefundPct: Number(map.admin_min_refund_pct ?? 0),
    cancellationsFrozen: map.cancellations_frozen === 'true',
  };
}

/**
 * Evaluate exact refund eligibility and amount based on Organizer Terms + Admin Terms.
 */
export function evaluateCancellation(ticket, event, settings, nowMs = Date.now()) {
  if (ticket.status === 'CANCELLED') {
    return { eligible: false, refundPct: 0, refundAmount: 0, appliedRule: 'Already Cancelled', reason: 'Ticket was already cancelled.' };
  }
  if (ticket.status === 'CHECKED_IN') {
    return { eligible: false, refundPct: 0, refundAmount: 0, appliedRule: 'Checked In', reason: 'Checked-in tickets cannot be cancelled.' };
  }
  if (ticket.status === 'RESALE_LISTED') {
    return { eligible: false, refundPct: 0, refundAmount: 0, appliedRule: 'Listed for Resale', reason: 'Delist your ticket from Verified Resale before cancelling.' };
  }

  const startMs = Date.parse(event.start_time);
  const endMs = Date.parse(event.end_time);
  if (Number.isFinite(endMs) && nowMs > endMs) {
    return { eligible: false, refundPct: 0, refundAmount: 0, appliedRule: 'Event Ended', reason: 'Expired tickets cannot be cancelled.' };
  }

  if (event.status === 'cancelled') {
    return {
      eligible: true,
      refundPct: 100,
      refundAmount: ticket.purchase_price,
      appliedRule: 'Admin Event Cancellation (100%)',
      reason: 'Event was cancelled by Platform Admin; full refund applies.',
    };
  }

  if (settings.cancellationsFrozen) {
    return {
      eligible: false,
      refundPct: 0,
      refundAmount: 0,
      appliedRule: 'Admin Global Freeze',
      reason: 'Platform Admin has temporarily frozen ticket cancellations.',
    };
  }

  const hoursUntilStart = (startMs - nowMs) / 3_600_000;
  if (hoursUntilStart <= 0) {
    return {
      eligible: false,
      refundPct: 0,
      refundAmount: 0,
      appliedRule: 'Event Started',
      reason: 'Cancellations close once the event has started.',
    };
  }

  // 1. Compute Organizer base refund %
  let organizerPct = 0;
  switch (event.cancellation_policy) {
    case 'flexible':
      organizerPct = hoursUntilStart >= 24 ? 100 : 50;
      break;
    case 'moderate':
      organizerPct = hoursUntilStart >= 48 ? 75 : hoursUntilStart >= 12 ? 25 : 0;
      break;
    case 'strict':
      organizerPct = hoursUntilStart >= 72 ? 50 : 0;
      break;
    case 'non_refundable':
    default:
      organizerPct = 0;
      break;
  }

  // 2. Apply Event-level Admin override & Platform Admin minimum floor
  let finalPct = organizerPct;
  let appliedRule = ORGANIZER_POLICIES[event.cancellation_policy]?.label ?? 'Organizer Terms';

  if (event.admin_policy_override === 'force_full_refund') {
    finalPct = 100;
    appliedRule = ADMIN_OVERRIDES.force_full_refund.label;
  } else if (event.admin_policy_override === 'force_no_refund') {
    finalPct = 0;
    appliedRule = ADMIN_OVERRIDES.force_no_refund.label;
  } else {
    if (event.admin_policy_override === 'min_50_refund' && finalPct < 50) {
      finalPct = 50;
      appliedRule = ADMIN_OVERRIDES.min_50_refund.label;
    }
    if (settings.adminMinRefundPct > finalPct) {
      finalPct = settings.adminMinRefundPct;
      appliedRule = `Admin Global Floor (${settings.adminMinRefundPct}% min)`;
    }
  }

  if (finalPct <= 0) {
    return {
      eligible: false,
      refundPct: 0,
      refundAmount: 0,
      appliedRule,
      reason: `${appliedRule}: 0% refundable (${Math.round(hoursUntilStart)}h before start).`,
    };
  }

  const refundAmount = Math.round((ticket.purchase_price * finalPct) / 100);
  return {
    eligible: true,
    refundPct: finalPct,
    refundAmount,
    appliedRule,
    reason: `${appliedRule} grants a ${finalPct}% refund (${Math.round(hoursUntilStart)}h before start).`,
  };
}

/**
 * Compute allowed resale price bounds for a ticket.
 */
export function evaluateResaleBounds(ticket, event, settings) {
  if (!event.resale_enabled) {
    return { allowed: false, reason: 'Verified resale is disabled for this event by the organizer.' };
  }
  if (event.status !== 'approved') {
    return { allowed: false, reason: 'Resale is paused while event is not active.' };
  }
  if (ticket.status !== 'ACTIVE') {
    return { allowed: false, reason: `Only ACTIVE tickets can be listed (current: ${ticket.status}).` };
  }
  const endMs = Date.parse(event.end_time);
  if (Number.isFinite(endMs) && Date.now() > endMs) {
    return { allowed: false, reason: 'Expired tickets cannot be resold.' };
  }

  const effectiveCapPct = Math.min(event.max_resale_markup_pct, settings.globalResaleCapPct);
  const minPrice = Math.max(100, Math.round(ticket.purchase_price * 0.5));
  const maxPrice = Math.round((ticket.purchase_price * effectiveCapPct) / 100);

  return {
    allowed: true,
    minPrice,
    maxPrice,
    effectiveCapPct,
    feePct: settings.resaleFeePct,
  };
}
