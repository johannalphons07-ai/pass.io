# pass.io

A dependency-free event ticketing platform: fair queues, sold-out standby waitlists,
30-second rotating QR passes, verified resale, and separate Host and Admin consoles.

Built with the Node HTTP server, the built-in `node:sqlite` (`DatabaseSync`) driver, and
vanilla ES modules. There are no npm runtime or build dependencies.

## Run locally

```bash
npm start
# open http://localhost:3000
```

The SQLite database is created and seeded automatically at `data/passio.db` on first start.

```bash
npm test
```

## Demo accounts

| Role | Name | Email | Password |
| --- | --- | --- | --- |
| Customer | Aarav Mehta | `aarav@pass.io` | `pass123` |
| Customer | Maya Kapoor | `maya@pass.io` | `pass123` |
| Host | Pulse Live Collective | `host@pass.io` | `pass123` |
| Host | Apex Arena Co. | `apex@pass.io` | `pass123` |
| Admin | pass.io Admin | `admin@pass.io` | `admin123` |

Customer accounts can also be switched instantly from the sign-in dialog. Host and Admin
accounts always require their password. Visitors start as a demo Customer (Aarav) until
they sign out.

## What each role can do

**Customer** — discover events, join fair queues / sold-out standby, check out with a
reservation token, view live 30-second QR passes, cancel under the event's policy, and
buy or sell on Verified Resale.

**Host (Host Studio)** — create events, edit title/venue/time/tiers/stars/poster, design
theatre/hall/stadium seat maps, delete events (active holders are refunded), toggle fair
queue and verified resale, change the organizer cancellation terms, admit queue batches
manually, and verify 30-second gate QRs.

**Admin (Admin Console)** — everything a Host can do for any event, plus create events,
approve/suspend/force-cancel events (100% automatic refunds), set per-event refund
overrides, configure global resale caps / refund floors / cancellation freeze, and review
the audit trail.

## Seat maps and passes

In the event editor, choose a **General Admission**, **Theatre / Auditorium**, **Hall /
Flat Floor**, or **Stadium / Arena** layout:

- Every pass tier (e.g. Platinum, Gold, Fan Pit) becomes a seat section.
- Each section defines its tier, number of rows, seats per row, and an optional aisle gap.
- Stadium sections also pick a zone — north, south, east, west, or floor — for the arena
  rendering.
- The editor shows a live, offline seat-map preview as you type.
- Seat labels are generated across the whole map (`A1`, `A2`, … `B1`) and are globally
  unique. Capacities are derived from the seat counts, not typed by hand.
- Customers pick a category, tap specific seats, and pay for up to 6 seats in one
  category per booking. Double-booked or out-of-map seats are rejected server-side.
- A layout change that would remove an already-sold seat is refused, so existing passes
  never point at a vanished seat.
- Seeded demo events keep their original built-in maps until a host chooses
  **Customize seat map**.

The API exposes the parsed map as `event.seatLayout` (`{ type, sections }`) alongside
`seatLayoutSeats` and `bookedSeats`, so any client can render it without extra calls.

## Project layout

```
src/
  server.js            HTTP server, static assets, route dispatch
  db/schema.js         SQLite schema (users, sessions, events, tiers, tickets, ...)
  db/seed.js           Demo users, events, tiers, tickets, resale listings
  routes/auth.js       Register, login, logout, session, demo switch, wallet top-up
  routes/events.js     Event listing + Host/Admin create, edit, delete, settings
  routes/bookings.js   Bookings, queue join/leave/admit, demo payments
  routes/resale.js     List, delist, buy verified resale tickets
  routes/gate.js       QR gate verification, Host and Admin dashboards
  lib/http.js          JSON helpers, cookies, sessions, role guards, audit log
  lib/qr.js            30s HMAC rotating QR signing and verification
  lib/queue.js         FIFO queue, ETA, reservation tokens, background admission ticks
  lib/policy.js        Organizer / Admin / global refund and resale policy resolution
  lib/seating.js       Seat layout validation, row labels, seat→tier lookup, capacities
  lib/sse.js           Server-sent events hub
public/
  index.html           App shell
  styles.css           Styling
  js/app.js            Router, top bar, session bootstrap, QR countdown ticker
  js/views/            Discover, tickets, resale, host, admin, modals, seat map
  js/qrcode.js         Offline ISO 18004 QR matrix + SVG renderer
  js/posters.js        Generative SVG event posters
tests/app.test.js      End-to-end API + unit tests
```

## Auth and security notes

- Passwords are hashed with `scrypt` and a random per-user salt.
- Sessions are random 192-bit ids stored in SQLite, sent as `HttpOnly`, `SameSite=Lax`
  cookies with a 7-day expiry.
- Every Host/Admin route re-checks the stored role. A Host can only edit, delete, or
  verify tickets for their own events; Admin can act on any event.
- The test harness can opt into `x-user-id` header identity via
  `createApp({ allowHeaderAuth: true })`. This is **off** in the real server so a client
  cannot impersonate another user.
- Listing non-public events (`/api/events?includeAll=true`) requires an Admin session.

This is a demo/teaching project, not production-ready: the demo switch, wallet top-up,
and payment gateway are simulated, the seeded passwords are public, and there is no
rate limiting or CSRF token layer.

## Testing two accounts at the same time

Login sessions are stored in a single `pio_session` cookie per browser, so two tabs in
the **same** browser share one account: signing in as the second host silently replaces
the first. If both tabs appear to manage the same events, check the Host Studio banner —
it names the account that is actually signed in.

To test Host A and Host B side by side, use one of:

- a normal window and a private/incognito window,
- two different browsers,
- two separate browser profiles.

Only the event owner sees that event in Host Studio and can edit, delete, admit its
queue, or verify its gate passes. Every Host/Admin mutation is also re-checked on the
server, so a forged request returns `403`. Admin intentionally sees all events.
