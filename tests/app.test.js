import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { generateRotatingQr, verifyRotatingQr, QR_WINDOW_MS } from '../src/lib/qr.js';
import { generateQrMatrix, renderQrSvg } from '../public/js/qrcode.js';

async function startTestApp() {
  const app = createApp({ dbPath: ':memory:', qrSecret: 'test-secret', enableQueueTicker: false, allowHeaderAuth: true });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const addr = app.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function req(path, { method = 'GET', userId = 'usr_aarav', body } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': userId,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    return { status: res.status, data };
  }

  return { app, req };
}

test('30s rotating QR validates live window, rejects expired slots, and rejects tampered tokens', () => {
  const nowMs = 1_760_000_012_000; // 2s into a 30s slot (1760000010000 is exact slot boundary)
  const ticket = {
    id: 'tkt_demo_1',
    qr_secret: 'secret_abc',
    transfer_version: 1,
    status: 'ACTIVE',
  };
  const activeEvent = { end_time: new Date(nowMs + 3_600_000).toISOString() };

  const qr = generateRotatingQr(ticket, activeEvent, 'srv-secret', nowMs);
  assert.equal(qr.active, true);
  assert.match(qr.payload, /^DT1:tkt_demo_1:\d+:[A-Za-z0-9_-]+$/);

  const ok = verifyRotatingQr(qr.payload, ticket, activeEvent, 'srv-secret', nowMs + 10_000);
  assert.equal(ok.valid, true);
  assert.equal(ok.code, 'VALID');

  // Expired after 35s (beyond 2s rollover grace)
  const expired = verifyRotatingQr(qr.payload, ticket, activeEvent, 'srv-secret', nowMs + QR_WINDOW_MS + 5_000);
  assert.equal(expired.valid, false);
  assert.equal(expired.code, 'QR_EXPIRED');

  // Tampered signature
  const tampered = verifyRotatingQr(`${qr.payload.slice(0, -4)}XXXX`, ticket, activeEvent, 'srv-secret', nowMs);
  assert.equal(tampered.valid, false);
  assert.equal(tampered.code, 'INVALID_SIGNATURE');

  // Event ended -> expired ticket
  const pastEvent = { end_time: new Date(nowMs - 10_000).toISOString() };
  const pastQr = generateRotatingQr(ticket, pastEvent, 'srv-secret', nowMs);
  assert.equal(pastQr.active, false);
  assert.equal(pastQr.status, 'EXPIRED');
});

test('QR SVG matrix encoder produces valid matrix & SVG for DT1 payloads', () => {
  const payload = 'DT1:tkt_aarav_zakir:58666667:AbCdEfGhIjKlMnOpQrStUv';
  const matrix = generateQrMatrix(payload);
  assert.ok(matrix.length >= 29);
  assert.equal(matrix.length, matrix[0].length);
  // Top-left finder corner module must be dark (1)
  assert.equal(matrix[0][0], 1);
  const svg = renderQrSvg(payload);
  assert.match(svg, /^<svg /);
  assert.ok(svg.includes('<rect'));
});

test('Fair Queue enforces position/ETA, requires admission token, and unlocks booking', async () => {
  const { app, req } = await startTestApp();
  try {
    // Booking queue-enabled evt_aurora without joining fails with 409
    const blocked = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_aarav',
      body: { eventId: 'evt_aurora', tierId: 'tier_au_ga', quantity: 1 },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.code, 'QUEUE_REQUIRED');

    // Join Fair Queue -> behind 4 seeded users (#5)
    const joined = await req('/api/events/evt_aurora/queue/join', {
      method: 'POST',
      userId: 'usr_aarav',
    });
    assert.equal(joined.status, 200);
    assert.equal(joined.data.queueState.status, 'WAITING');
    assert.equal(joined.data.queueState.position, 5);
    assert.ok(joined.data.queueState.etaSeconds > 0);

    // Host admits 5 users in queue
    const admitted = await req('/api/events/evt_aurora/queue/admit', {
      method: 'POST',
      userId: 'usr_host',
      body: { count: 5 },
    });
    assert.equal(admitted.status, 200);
    assert.equal(admitted.data.admittedCount, 5);

    // Aarav now holds ADMITTED reservationToken
    const qStatus = await req('/api/events/evt_aurora/queue/status', { userId: 'usr_aarav' });
    assert.equal(qStatus.data.queueState.status, 'ADMITTED');
    assert.ok(qStatus.data.queueState.reservationToken);

    // Booking succeeds using reservationToken
    const booked = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_aarav',
      body: {
        eventId: 'evt_aurora',
        tierId: 'tier_au_ga',
        quantity: 1,
        reservationToken: qStatus.data.queueState.reservationToken,
      },
    });
    assert.equal(booked.status, 201);
    assert.equal(booked.data.tickets.length, 1);
  } finally {
    app.close();
  }
});

test('Verified Resale enforces markup caps, transfers ownership, and invalidates seller QR', async () => {
  const { app, req } = await startTestApp();
  try {
    // Aarav's ticket tkt_aarav_jazz (face value 1999, event cap 100%)
    const overCap = await req('/api/tickets/tkt_aarav_jazz/resale', {
      method: 'POST',
      userId: 'usr_aarav',
      body: { askingPrice: 2500 },
    });
    assert.equal(overCap.status, 400);
    assert.equal(overCap.data.code, 'INVALID_PRICE');

    // Capture Aarav's old live QR before selling
    const oldQrRes = await req('/api/tickets/tkt_aarav_jazz/qr', { userId: 'usr_aarav' });
    const oldPayload = oldQrRes.data.qr.payload;

    // List within cap (1999)
    const listed = await req('/api/tickets/tkt_aarav_jazz/resale', {
      method: 'POST',
      userId: 'usr_aarav',
      body: { askingPrice: 1999 },
    });
    assert.equal(listed.status, 201);

    // Maya buys Aarav's resale ticket
    const bought = await req(`/api/resale/${listed.data.listingId}/buy`, {
      method: 'POST',
      userId: 'usr_maya',
    });
    assert.equal(bought.status, 200);
    assert.equal(bought.data.ticket.owner_id, 'usr_maya');
    assert.equal(bought.data.ticket.transfer_version, 2);

    // Host gate (evt_jazz belongs to usr_host2) rejects Aarav's old pre-sale QR payload!
    const gateOld = await req('/api/gate/verify', {
      method: 'POST',
      userId: 'usr_host2',
      body: { payload: oldPayload, checkIn: false },
    });
    assert.equal(gateOld.status, 200);
    assert.equal(gateOld.data.result.valid, false);
    assert.equal(gateOld.data.result.code, 'INVALID_SIGNATURE');

    // Maya's newly issued QR payload verifies cleanly & checks in!
    const mayaQr = await req('/api/tickets/tkt_aarav_jazz/qr', { userId: 'usr_maya' });
    const gateNew = await req('/api/gate/verify', {
      method: 'POST',
      userId: 'usr_host2',
      body: { payload: mayaQr.data.qr.payload, checkIn: true },
    });
    assert.equal(gateNew.data.result.valid, true);
    assert.equal(gateNew.data.checkedInNow, true);
  } finally {
    app.close();
  }
});

test('Cancellations honor Admin Override over Organizer Terms and Admin Force-Cancel issues 100% refunds', async () => {
  const { app, req } = await startTestApp();
  try {
    // Book evt_noir (Organizer: non_refundable, Admin override: min_50_refund)
    const booked = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_aarav',
      body: { eventId: 'evt_noir', tierId: 'tier_nr_ga', quantity: 1 },
    });
    assert.equal(booked.status, 201);
    const ticketId = booked.data.tickets[0].id;

    // Preview cancellation -> 50% refund because of Admin Override!
    const preview = await req(`/api/tickets/${ticketId}/cancel-preview`, { userId: 'usr_aarav' });
    assert.equal(preview.data.evaluation.eligible, true);
    assert.equal(preview.data.evaluation.refundPct, 50);

    // Execute cancellation
    const cancelled = await req(`/api/tickets/${ticketId}/cancel`, {
      method: 'POST',
      userId: 'usr_aarav',
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.evaluation.refundAmount, 1100); // 50% of 2199 rounded

    // Admin force-cancels evt_zakir -> refunds Aarav's tkt_aarav_zakir 100%
    const forceCancel = await req('/api/admin/events/evt_zakir', {
      method: 'PATCH',
      userId: 'usr_admin',
      body: { status: 'cancelled' },
    });
    assert.equal(forceCancel.status, 200);
    assert.ok(forceCancel.data.autoRefundedCount >= 1);

    const aaravTickets = await req('/api/tickets', { userId: 'usr_aarav' });
    const zakirTicket = aaravTickets.data.tickets.find((t) => t.id === 'tkt_aarav_zakir');
    assert.equal(zakirTicket.status, 'CANCELLED');
    assert.equal(zakirTicket.refund_amount, 2999);
  } finally {
    app.close();
  }
});

test('Host event creation, Admin global settings, Standby promotion on cancel, and static assets', async () => {
  const { app, req } = await startTestApp();
  try {
    const addr = app.server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Static assets served cleanly with pass.io branding
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type'), /text\/html/);
    const html = await htmlRes.text();
    assert.ok(html.includes('pass.io'));

    const jsRes = await fetch(`${baseUrl}/js/app.js`);
    assert.equal(jsRes.status, 200);

    // Host creates a new event with 1 ticket, Aarav books it, Maya joins standby, Aarav cancels -> Maya promoted!
    const created = await req('/api/host/events', {
      method: 'POST',
      userId: 'usr_host',
      body: {
        title: 'Secret Rooftop Listening',
        city: 'Mumbai',
        venue: 'Bandra Terrace',
        cancellationPolicy: 'flexible',
        tiers: [{ name: 'Single Spot', price: 1500, qty: 1 }],
      },
    });
    assert.equal(created.status, 201);
    const evId = created.data.event.id;
    const tierId = created.data.event.tiers[0].id;

    const booked = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_aarav',
      body: { eventId: evId, tierId, quantity: 1 },
    });
    assert.equal(booked.status, 201);

    // Now sold out -> Maya joins waitlist in standby mode
    const standbyJoin = await req(`/api/events/${evId}/queue/join`, {
      method: 'POST',
      userId: 'usr_maya',
    });
    assert.equal(standbyJoin.data.queueState.mode, 'standby');
    assert.equal(standbyJoin.data.queueState.status, 'WAITING');

    // Aarav cancels -> standby waitlist promotes Maya automatically
    const cancelRes = await req(`/api/tickets/${booked.data.tickets[0].id}/cancel`, {
      method: 'POST',
      userId: 'usr_aarav',
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.promotedStandby, 1);

    const mayaQueue = await req(`/api/events/${evId}/queue/status`, { userId: 'usr_maya' });
    assert.equal(mayaQueue.data.queueState.status, 'ADMITTED');

    // Admin updates global platform settings & checks dashboard
    const settingsRes = await req('/api/admin/settings', {
      method: 'PATCH',
      userId: 'usr_admin',
      body: { globalResaleCapPct: 105, adminMinRefundPct: 25 },
    });
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.data.settings.globalResaleCapPct, 105);

    const adminDash = await req('/api/admin/dashboard', { userId: 'usr_admin' });
    assert.equal(adminDash.status, 200);
    assert.ok(adminDash.data.auditLogs.length > 0);
  } finally {
    app.close();
  }
});

test('Auth register/login/logout, guest guard, and Host/Admin event create, edit & delete', async () => {
  const { app, req } = await startTestApp();
  try {
    const addr = app.server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Guest cannot view /api/tickets without session
    const guestTickets = await fetch(`${baseUrl}/api/tickets`);
    assert.equal(guestTickets.status, 401);

    // Fresh /api/auth/me: visitor must login first; no default auto-login
    const defaultMe = await (await fetch(`${baseUrl}/api/auth/me`)).json();
    assert.equal(defaultMe.user, null);

    // Register a new Host account
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Nova Events',
        email: 'nova@pass.io',
        password: 'secret123',
        role: 'host',
      }),
    });
    assert.equal(regRes.status, 201);
    const setCookie = regRes.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('pio_session='));
    const cookieHeader = setCookie.split(';')[0];

    // Logout sets pio_logged_out=1 and clears session, login restores session
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(logoutRes.status, 200);
    const afterLogoutMe = await (
      await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: `${cookieHeader}; pio_logged_out=1` } })
    ).json();
    assert.equal(afterLogoutMe.user, null);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nova@pass.io', password: 'secret123' }),
    });
    assert.equal(loginRes.status, 200);
    const hostCookie = loginRes.headers.get('set-cookie').split(';')[0];

    // Host creates an event using session cookie
    const createRes = await fetch(`${baseUrl}/api/host/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({
        title: 'Nova Synth Night',
        city: 'Bengaluru',
        venue: 'Indiranagar Loft',
        tiers: [{ name: 'Early Bird', price: 1200, qty: 40 }],
      }),
    });
    assert.equal(createRes.status, 201);
    const createdEv = (await createRes.json()).event;
    const tierId = createdEv.tiers[0].id;

    // Host edits event title & tier price/capacity
    const editRes = await fetch(`${baseUrl}/api/host/events/${createdEv.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({
        title: 'Nova Synth Night (Extended)',
        tierUpdates: [{ id: tierId, name: 'VIP Loft', price: 1800, totalQty: 60 }],
      }),
    });
    assert.equal(editRes.status, 200);
    const editedEv = (await editRes.json()).event;
    assert.equal(editedEv.title, 'Nova Synth Night (Extended)');
    assert.equal(editedEv.tiers[0].price, 1800);
    assert.equal(editedEv.tiers[0].total_qty, 60);

    // Aarav books 1 ticket, then Admin deletes the event -> Aarav refunded & event gone
    const booked = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_aarav',
      body: { eventId: createdEv.id, tierId, quantity: 1 },
    });
    assert.equal(booked.status, 201);

    const adminDel = await req(`/api/admin/events/${createdEv.id}`, {
      method: 'DELETE',
      userId: 'usr_admin',
    });
    assert.equal(adminDel.status, 200);
    assert.equal(adminDel.data.deleted, true);
    assert.equal(adminDel.data.refundedCount, 1);

    const fetchDeleted = await req(`/api/events/${createdEv.id}`, { userId: 'usr_admin' });
    assert.equal(fetchDeleted.status, 404);
  } finally {
    app.close();
  }
});

test('Passwordless demo switch restricted to Customers; Host/Admin login, poster upload, and stars lineup', async () => {
  const { app } = await startTestApp();
  const fs = await import('node:fs');
  const path = await import('node:path');
  let uploadedRelUrl = null;

  try {
    const addr = app.server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Customer demo switch succeeds (usr_rohan)
    const custSwitch = await fetch(`${baseUrl}/api/auth/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'usr_rohan' }),
    });
    assert.equal(custSwitch.status, 200);
    assert.equal((await custSwitch.json()).user.role, 'user');

    // 2. Passwordless switch to Admin or Host is blocked with 403
    const adminSwitch = await fetch(`${baseUrl}/api/auth/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'usr_admin' }),
    });
    assert.equal(adminSwitch.status, 403);

    const hostSwitch = await fetch(`${baseUrl}/api/auth/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'usr_host' }),
    });
    assert.equal(hostSwitch.status, 403);

    // 3. Admin login with password succeeds
    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@pass.io', password: 'admin123' }),
    });
    assert.equal(adminLogin.status, 200);

    // 4. Host login + image upload + create event with stars lineup & location
    const hostLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'apex@pass.io', password: 'pass123' }),
    });
    assert.equal(hostLogin.status, 200);
    const hostCookie = hostLogin.headers.get('set-cookie').split(';')[0];

    // 1x1 PNG base64
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const uploadRes = await fetch(`${baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ filename: 'poster.png', dataUrl: tinyPng }),
    });
    assert.equal(uploadRes.status, 201);
    uploadedRelUrl = (await uploadRes.json()).url;
    assert.match(uploadedRelUrl, /^\/uploads\/img_.*\.png$/);

    // Verify uploaded file is served back
    const imgGet = await fetch(`${baseUrl}${uploadedRelUrl}`);
    assert.equal(imgGet.status, 200);
    assert.equal(imgGet.headers.get('content-type'), 'image/png');

    const evCreate = await fetch(`${baseUrl}/api/host/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({
        title: 'Apex Electronic Dome',
        city: 'Hyderabad',
        venue: 'Hitex Exhibition Center',
        venueAddress: 'Izzat Nagar, Madhapur, Hyderabad',
        posterUrl: uploadedRelUrl,
        language: 'English',
        ageLimit: '18+ yrs',
        durationText: '5 hrs',
        lineup: [
          { name: 'Anyma', role: 'Headliner' },
          { name: 'Arjun Vagale', role: 'Support' },
        ],
        tiers: [{ name: 'Arena Pass', price: 2999, qty: 200 }],
      }),
    });
    assert.equal(evCreate.status, 201);
    const created = (await evCreate.json()).event;
    assert.equal(created.poster_url, uploadedRelUrl);
    assert.equal(created.venue_address, 'Izzat Nagar, Madhapur, Hyderabad');
    assert.equal(created.lineup.length, 2);
    assert.equal(created.lineup[0].name, 'Anyma');
  } finally {
    if (uploadedRelUrl) {
      const diskPath = path.resolve(process.cwd(), 'public', uploadedRelUrl.slice(1));
      fs.rmSync(diskPath, { force: true });
    }
    app.close();
  }
});

test('Production mode ignores x-user-id impersonation and hides non-public events', async () => {
  // No allowHeaderAuth: this is exactly how `npm start` configures the server.
  const app = createApp({ dbPath: ':memory:', qrSecret: 'test-secret', enableQueueTicker: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;

  try {
    const spoofed = await fetch(`${baseUrl}/api/admin/dashboard`, {
      headers: { 'x-user-id': 'usr_admin' },
    });
    assert.equal(spoofed.status, 401);

    const spoofedEvents = await fetch(`${baseUrl}/api/events?includeAll=true`, {
      headers: { 'x-user-id': 'usr_admin' },
    });
    assert.equal(spoofedEvents.status, 403);

    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@pass.io', password: 'admin123' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const adminEvents = await fetch(`${baseUrl}/api/events?includeAll=true`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminEvents.status, 200);
    assert.ok((await adminEvents.json()).events.length >= 6);
  } finally {
    app.close();
  }
});

test('Hosts can see and control only their own events; Admin can control any event', async () => {
  const { app, req } = await startTestApp();
  try {
    const create = (userId, title, venue) =>
      req('/api/host/events', {
        method: 'POST',
        userId,
        body: {
          title,
          venue,
          city: 'Pune',
          startTime: '2027-06-01T19:00:00+05:30',
          tiers: [{ name: 'GA', price: 1000, qty: 20 }],
        },
      });

    const pulseEvent = await create('usr_host', 'Pulse Only Show', 'Pulse Hall');
    const apexEvent = await create('usr_host2', 'Apex Only Show', 'Apex Arena');
    assert.equal(pulseEvent.status, 201);
    assert.equal(apexEvent.status, 201);
    const pulseId = pulseEvent.data.event.id;
    const apexId = apexEvent.data.event.id;
    const apexTierId = apexEvent.data.event.tiers[0].id;

    // Dashboards are scoped to the signed-in host.
    const pulseDash = await req('/api/host/dashboard', { userId: 'usr_host' });
    const pulseIds = pulseDash.data.events.map((e) => e.id);
    assert.ok(pulseIds.includes(pulseId));
    assert.ok(!pulseIds.includes(apexId));

    const apexDash = await req('/api/host/dashboard', { userId: 'usr_host2' });
    const apexIds = apexDash.data.events.map((e) => e.id);
    assert.ok(apexIds.includes(apexId));
    assert.ok(!apexIds.includes(pulseId));

    // Cross-host mutations are rejected.
    const hijackEdit = await req(`/api/host/events/${apexId}`, {
      method: 'PATCH',
      userId: 'usr_host',
      body: { title: 'Hijacked' },
    });
    assert.equal(hijackEdit.status, 403);

    const hijackDelete = await req(`/api/host/events/${apexId}`, {
      method: 'DELETE',
      userId: 'usr_host',
    });
    assert.equal(hijackDelete.status, 403);

    const hijackQueue = await req(`/api/events/${apexId}/queue/admit`, {
      method: 'POST',
      userId: 'usr_host',
      body: { count: 1 },
    });
    assert.equal(hijackQueue.status, 403);

    // A host cannot POST to the Admin-scoped create endpoint.
    const hijackAdminCreate = await req('/api/admin/events', {
      method: 'POST',
      userId: 'usr_host',
      body: { title: 'Sneaky', venue: 'X', city: 'Pune' },
    });
    assert.equal(hijackAdminCreate.status, 403);

    // Gate verification is scoped to the event owner.
    const booked = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_aarav',
      body: { eventId: apexId, tierId: apexTierId, quantity: 1 },
    });
    assert.equal(booked.status, 201);
    const qr = await req(`/api/tickets/${booked.data.tickets[0].id}/qr`, { userId: 'usr_aarav' });

    const pulseGate = await req('/api/gate/verify', {
      method: 'POST',
      userId: 'usr_host',
      body: { payload: qr.data.qr.payload, checkIn: false },
    });
    assert.equal(pulseGate.status, 403);

    const apexGate = await req('/api/gate/verify', {
      method: 'POST',
      userId: 'usr_host2',
      body: { payload: qr.data.qr.payload, checkIn: false },
    });
    assert.equal(apexGate.status, 200);
    assert.equal(apexGate.data.result.valid, true);

    // Admin may edit (and later delete) any host's event.
    const adminEdit = await req(`/api/admin/events/${apexId}`, {
      method: 'PATCH',
      userId: 'usr_admin',
      body: { title: 'Apex Only Show (Admin Reviewed)' },
    });
    assert.equal(adminEdit.status, 200);
  } finally {
    app.close();
  }
});

test('Custom theatre, hall and stadium layouts drive seat booking and capacity', async () => {
  const { app, req } = await startTestApp();
  try {
    const baseEvent = {
      category: 'Theatre',
      city: 'Pune',
      venue: 'Grand Auditorium',
      startTime: '2027-08-01T19:00:00+05:30',
    };

    const created = await req('/api/host/events', {
      method: 'POST',
      userId: 'usr_host',
      body: {
        ...baseEvent,
        title: 'Layout Lab: Theatre',
        tiers: [
          { key: 'gold', name: 'Gold', price: 1500, qty: 12, perks: 'Rows A–B' },
          { key: 'plat', name: 'Platinum', price: 3000, qty: 8, perks: 'Rows C–D' },
        ],
        seatLayout: {
          type: 'theatre',
          sections: [
            { name: 'Gold', tierKey: 'gold', rows: 2, seatsPerRow: 6, aisleAfter: 3 },
            { name: 'Platinum', tierKey: 'plat', rows: 2, seatsPerRow: 4, aisleAfter: 2 },
          ],
        },
      },
    });
    assert.equal(created.status, 201);
    const ev = created.data.event;
    assert.equal(ev.seatLayout.type, 'theatre');
    assert.deepEqual(ev.seatLayout.sections.map((s) => s.rowLabels), [['A', 'B'], ['C', 'D']]);
    const gold = ev.tiers.find((t) => t.name === 'Gold');
    const plat = ev.tiers.find((t) => t.name === 'Platinum');
    assert.equal(gold.total_qty, 12);
    assert.equal(plat.total_qty, 8);

    // Seat-level booking works and stores the label.
    const book = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_aarav',
      body: { eventId: ev.id, tierId: gold.id, seatLabels: ['A1'] },
    });
    assert.equal(book.status, 201);
    assert.equal(book.data.tickets[0].seat_label, 'A1');

    // Same seat cannot be double booked.
    const duplicate = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_maya',
      body: { eventId: ev.id, tierId: gold.id, seatLabels: ['A1'] },
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.data.code, 'SEAT_TAKEN');

    // A Platinum seat cannot be bought through the Gold tier.
    const mismatch = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_maya',
      body: { eventId: ev.id, tierId: gold.id, seatLabels: ['D1'] },
    });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.data.code, 'SEAT_TIER_MISMATCH');

    // A seated event cannot be booked as a generic quantity.
    const noSeats = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_maya',
      body: { eventId: ev.id, tierId: gold.id, quantity: 2 },
    });
    assert.equal(noSeats.status, 400);
    assert.equal(noSeats.data.code, 'SEAT_REQUIRED');

    // Seats outside the map are rejected.
    const invalidSeat = await req('/api/bookings', {
      method: 'POST',
      userId: 'usr_maya',
      body: { eventId: ev.id, tierId: gold.id, seatLabels: ['Z9'] },
    });
    assert.equal(invalidSeat.status, 400);
    assert.equal(invalidSeat.data.code, 'INVALID_SEAT');

    // Growing Platinum to 3 rows resyncs its capacity to 12.
    const grown = await req(`/api/host/events/${ev.id}`, {
      method: 'PATCH',
      userId: 'usr_host',
      body: {
        seatLayout: {
          type: 'theatre',
          sections: [
            { name: 'Gold', tierKey: gold.id, rows: 2, seatsPerRow: 6, aisleAfter: 3, rowLabels: ['A', 'B'] },
            { name: 'Platinum', tierKey: plat.id, rows: 3, seatsPerRow: 4, aisleAfter: 2, rowLabels: ['C', 'D', 'E'] },
          ],
        },
      },
    });
    assert.equal(grown.status, 200);
    assert.equal(grown.data.event.tiers.find((t) => t.name === 'Platinum').total_qty, 12);

    // Moving the sold Gold seat A1 into the Platinum tier is rejected.
    const recategorized = await req(`/api/host/events/${ev.id}`, {
      method: 'PATCH',
      userId: 'usr_host',
      body: {
        seatLayout: {
          type: 'theatre',
          sections: [
            { name: 'Gold', tierKey: plat.id, rows: 2, seatsPerRow: 6, aisleAfter: 3, rowLabels: ['A', 'B'] },
            { name: 'Platinum', tierKey: plat.id, rows: 3, seatsPerRow: 4, aisleAfter: 2, rowLabels: ['C', 'D', 'E'] },
          ],
        },
      },
    });
    assert.equal(recategorized.status, 400);
    assert.equal(recategorized.data.code, 'SEAT_CATEGORY_CONFLICT');

    // A layout change that would orphan sold seat A1 is rejected.
    const orphan = await req(`/api/host/events/${ev.id}`, {
      method: 'PATCH',
      userId: 'usr_host',
      body: {
        seatLayout: {
          type: 'theatre',
          sections: [
            { name: 'Gold', tierKey: gold.id, rows: 2, seatsPerRow: 6, aisleAfter: 3, rowLabels: ['F', 'G'] },
            { name: 'Platinum', tierKey: plat.id, rows: 3, seatsPerRow: 4, aisleAfter: 2, rowLabels: ['C', 'D', 'E'] },
          ],
        },
      },
    });
    assert.equal(orphan.status, 400);
    assert.equal(orphan.data.code, 'SEAT_LAYOUT_CONFLICT');

    // Adding a tier and a section for it in the same edit works (UI "Add Tier").
    const addedTier = await req(`/api/host/events/${ev.id}`, {
      method: 'PATCH',
      userId: 'usr_host',
      body: {
        tierUpdates: [
          { id: gold.id, name: 'Gold', price: 1500, totalQty: 12, perks: 'Rows A–B' },
          { id: plat.id, name: 'Platinum', price: 3000, totalQty: 12, perks: 'Rows C–E' },
          { key: 'balcony', name: 'Balcony', price: 800, qty: 8, perks: 'Rows F–G' },
        ],
        seatLayout: {
          type: 'theatre',
          sections: [
            { name: 'Gold', tierKey: gold.id, rows: 2, seatsPerRow: 6, aisleAfter: 3, rowLabels: ['A', 'B'] },
            { name: 'Platinum', tierKey: plat.id, rows: 3, seatsPerRow: 4, aisleAfter: 2, rowLabels: ['C', 'D', 'E'] },
            { name: 'Balcony', tierKey: 'balcony', rows: 2, seatsPerRow: 4, aisleAfter: 2 },
          ],
        },
      },
    });
    assert.equal(addedTier.status, 200);
    const balcony = addedTier.data.event.tiers.find((t) => t.name === 'Balcony');
    assert.ok(balcony);
    assert.equal(balcony.total_qty, 8);
    assert.deepEqual(
      addedTier.data.event.seatLayout.sections.find((s) => s.name === 'Balcony').rowLabels,
      ['F', 'G']
    );

    // Re-saving the stored map (tierId based) is a no-op and stays valid.
    const reloaded = await req(`/api/events/${ev.id}`);
    assert.equal(reloaded.data.event.seatLayout.sections.length, 3);
    const resaved = await req(`/api/host/events/${ev.id}`, {
      method: 'PATCH',
      userId: 'usr_host',
      body: { seatLayout: reloaded.data.event.seatLayout },
    });
    assert.equal(resaved.status, 200);

    // Removing the map entirely is blocked while seat A1 is sold.
    const wiped = await req(`/api/host/events/${ev.id}`, {
      method: 'PATCH',
      userId: 'usr_host',
      body: { seatLayout: { type: 'none', sections: [] } },
    });
    assert.equal(wiped.status, 400);
    assert.equal(wiped.data.code, 'SEAT_LAYOUT_CONFLICT');

    // Hall maps are stored as hall in JSON (legacy column stays theatre-family).
    const hall = await req('/api/host/events', {
      method: 'POST',
      userId: 'usr_host',
      body: {
        ...baseEvent,
        title: 'Layout Lab: Hall',
        tiers: [{ key: 'ga', name: 'Floor', price: 999, qty: 20 }],
        seatLayout: {
          type: 'hall',
          sections: [{ name: 'Floor', tierKey: 'ga', rows: 2, seatsPerRow: 10, aisleAfter: 5 }],
        },
      },
    });
    assert.equal(hall.status, 201);
    assert.equal(hall.data.event.seatLayout.type, 'hall');
    assert.equal(hall.data.event.seat_layout_type, 'theatre');

    // Stadium maps preserve zones for the arena renderer.
    const stadium = await req('/api/host/events', {
      method: 'POST',
      userId: 'usr_host2',
      body: {
        ...baseEvent,
        title: 'Layout Lab: Stadium',
        tiers: [
          { key: 'north', name: 'North Stand', price: 1200, qty: 10 },
          { key: 'vip', name: 'Pavilion VIP', price: 4500, qty: 6 },
        ],
        seatLayout: {
          type: 'stadium',
          sections: [
            { name: 'North Stand', tierKey: 'north', zone: 'north', rows: 1, seatsPerRow: 10, aisleAfter: 5 },
            { name: 'Pavilion VIP', tierKey: 'vip', zone: 'south', rows: 1, seatsPerRow: 6, aisleAfter: 3 },
          ],
        },
      },
    });
    assert.equal(stadium.status, 201);
    assert.equal(stadium.data.event.seatLayout.type, 'stadium');
    assert.deepEqual(stadium.data.event.seatLayout.sections.map((s) => s.zone), ['north', 'south']);

    // Every tier on a seated event must own at least one section.
    const unlinked = await req('/api/host/events', {
      method: 'POST',
      userId: 'usr_host',
      body: {
        ...baseEvent,
        title: 'Layout Lab: Unlinked Tier',
        tiers: [
          { key: 'a', name: 'Linked', price: 1000, qty: 4 },
          { key: 'b', name: 'Orphan', price: 2000, qty: 4 },
        ],
        seatLayout: {
          type: 'theatre',
          sections: [{ name: 'Linked', tierKey: 'a', rows: 1, seatsPerRow: 4 }],
        },
      },
    });
    assert.equal(unlinked.status, 400);
    assert.equal(unlinked.data.code, 'TIER_WITHOUT_SECTION');
  } finally {
    app.close();
  }
});
