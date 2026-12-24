import crypto from 'node:crypto';
import { hashPassword } from '../lib/auth.js';

export function seedDatabase(db, nowMs = Date.now()) {
  const existingUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const nowIso = new Date(nowMs).toISOString();
  const defaultHash = hashPassword('pass123');
  const adminHash = hashPassword('admin123');

  const seededLineups = {
    evt_aurora: {
      venue_address: 'Sector 7, Nerul, Navi Mumbai 400706 · Gate 4 VIP Entry',
      language: 'English / Instrumental',
      age_limit: '14+ yrs',
      duration_text: '4h 30m',
      lineup_json: JSON.stringify([
        { name: 'AURORA', role: 'Headliner · Live Vocals & Synth' },
        { name: 'Bombay Chamber Orchestra', role: '40-Piece Live Strings' },
        { name: 'Ritviz', role: 'Opening Set' },
      ]),
    },
    evt_zakir: {
      venue_address: '100 Feet Road, Indiranagar, Bengaluru 560038',
      language: 'Hindi',
      age_limit: '16+ yrs',
      duration_text: '2h 15m',
      lineup_json: JSON.stringify([
        { name: 'Zakir Khan', role: 'Lead Performer' },
        { name: 'Anubhav Singh Bassi', role: 'Surprise Guest' },
      ]),
    },
    evt_jazz: {
      venue_address: 'One Style Mile, Mehrauli, New Delhi 110030',
      language: 'Instrumental / English',
      age_limit: '21+ yrs',
      duration_text: '3h 30m',
      lineup_json: JSON.stringify([
        { name: 'The Blue Note Quartet', role: 'Live Jazz Ensemble' },
        { name: 'DJ MoCity', role: 'All-Vinyl Selector' },
      ]),
    },
    evt_derby: {
      venue_address: 'D Road, Churchgate, Mumbai 400020 · North Stand Entry',
      language: 'Live Match Commentary',
      age_limit: 'All Ages',
      duration_text: '4h 00m',
      lineup_json: JSON.stringify([
        { name: 'Mumbai Titans XI', role: 'Home Squad' },
        { name: 'Chennai Kings XI', role: 'Visiting Squad' },
      ]),
    },
    evt_noir: {
      venue_address: 'Raja Bahadur Mill Road, Sangamwadi, Pune 411001',
      language: 'English',
      age_limit: '18+ yrs',
      duration_text: '1h 45m',
      lineup_json: JSON.stringify([
        { name: 'Kalki Koechlin', role: 'Lead Narrator' },
        { name: 'Jim Sarbh', role: 'The Inspector' },
        { name: 'Troupe Noir', role: 'Ensemble Cast' },
      ]),
    },
    evt_past: {
      venue_address: 'Dr. E. Moses Rd, Mahalaxmi, Mumbai 400011',
      language: 'Electronic / Instrumental',
      age_limit: '21+ yrs',
      duration_text: '6h 00m',
      lineup_json: JSON.stringify([
        { name: 'Kohra', role: 'Modular Live' },
        { name: 'BLOT!', role: 'A/V Closing Set' },
      ]),
    },
  };

  if (existingUsers > 0) {
    // Ensure new demo accounts & admin password + lineups exist on existing DBs
    const upsertDemo = db.prepare(
      'INSERT OR IGNORE INTO users (id, name, email, password_hash, role, wallet_balance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    upsertDemo.run('usr_rohan', 'Rohan Kapoor', 'rohan@pass.io', defaultHash, 'user', 28000, nowIso);
    upsertDemo.run('usr_host2', 'Apex Arena Co.', 'apex@pass.io', defaultHash, 'host', 95000, nowIso);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(adminHash, 'usr_admin');

    const missing = db.prepare('SELECT id FROM users WHERE password_hash IS NULL').all();
    if (missing.length > 0) {
      const stmt = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
      for (const u of missing) stmt.run(defaultHash, u.id);
    }

    const evUpd = db.prepare(
      'UPDATE events SET venue_address = ?, language = ?, age_limit = ?, duration_text = ?, lineup_json = ? WHERE id = ? AND lineup_json = \'[]\''
    );
    for (const [id, info] of Object.entries(seededLineups)) {
      evUpd.run(info.venue_address, info.language, info.age_limit, info.duration_text, info.lineup_json, id);
    }

    // Backfill seat layouts & sample seat labels
    db.prepare("UPDATE events SET seat_layout_type = 'stadium' WHERE id IN ('evt_aurora', 'evt_derby') AND seat_layout_type = 'none'").run();
    db.prepare("UPDATE events SET seat_layout_type = 'theatre' WHERE id IN ('evt_zakir', 'evt_noir') AND seat_layout_type = 'none'").run();
    db.prepare("UPDATE tickets SET seat_label = 'B4' WHERE id = 'tkt_aarav_zakir' AND seat_label = ''").run();
    db.prepare("UPDATE tickets SET seat_label = 'N-12' WHERE id = 'tkt_maya_derby' AND seat_label = ''").run();
    db.prepare("UPDATE tickets SET seat_label = 'P-04' WHERE id = 'tkt_maya_aurora' AND seat_label = ''").run();
    return;
  }

  const isoOffset = (hours) => new Date(nowMs + hours * 3_600_000).toISOString();

  // Platform settings
  const insertSetting = db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)'
  );
  insertSetting.run('global_resale_cap_pct', '115', nowIso);
  insertSetting.run('resale_fee_pct', '5', nowIso);
  insertSetting.run('admin_min_refund_pct', '0', nowIso);
  insertSetting.run('cancellations_frozen', 'false', nowIso);

  // Users (Customers & Hosts pw: pass123; Admin pw: admin123)
  const insertUser = db.prepare(
    'INSERT INTO users (id, name, email, password_hash, role, wallet_balance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  insertUser.run('usr_aarav', 'Aarav Mehta', 'aarav@pass.io', defaultHash, 'user', 35000, nowIso);
  insertUser.run('usr_maya', 'Maya Kapoor', 'maya@pass.io', defaultHash, 'user', 24000, nowIso);
  insertUser.run('usr_rohan', 'Rohan Kapoor', 'rohan@pass.io', defaultHash, 'user', 28000, nowIso);
  insertUser.run('usr_host', 'Pulse Live Collective', 'host@pass.io', defaultHash, 'host', 120000, nowIso);
  insertUser.run('usr_host2', 'Apex Arena Co.', 'apex@pass.io', defaultHash, 'host', 95000, nowIso);
  insertUser.run('usr_admin', 'pass.io Admin', 'admin@pass.io', adminHash, 'admin', 0, nowIso);
  insertUser.run('usr_q1', 'Rohan Verma', 'rohan@demo.io', defaultHash, 'user', 15000, nowIso);
  insertUser.run('usr_q2', 'Ananya Iyer', 'ananya@demo.io', defaultHash, 'user', 15000, nowIso);
  insertUser.run('usr_q3', 'Kabir Nair', 'kabir@demo.io', defaultHash, 'user', 15000, nowIso);
  insertUser.run('usr_q4', 'Diya Sharma', 'diya@demo.io', defaultHash, 'user', 15000, nowIso);

  // Events
  const insertEvent = db.prepare(`
    INSERT INTO events (
      id, host_id, title, subtitle, category, city, venue,
      start_time, end_time, poster_theme, venue_address, language, age_limit, duration_text, lineup_json,
      seat_layout_type, description, cancellation_policy, admin_policy_override, resale_enabled,
      max_resale_markup_pct, queue_enabled, queue_batch_size, queue_tick_seconds,
      status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertEvent.run(
    'evt_aurora',
    'usr_host',
    'AURORA: Eclipse Tour',
    'Live A/V Stadium Experience with Full Orchestra',
    'Music',
    'Mumbai',
    'DY Patil Arena, Navi Mumbai',
    isoOffset(120),
    isoOffset(125),
    'aurora',
    seededLineups.evt_aurora.venue_address,
    seededLineups.evt_aurora.language,
    seededLineups.evt_aurora.age_limit,
    seededLineups.evt_aurora.duration_text,
    seededLineups.evt_aurora.lineup_json,
    'stadium',
    'A high-demand stadium spectacle protected by Waitlisting admission, 30-second cryptographic rotating passes, and anti-scalping verified resale capped at 110% of face value.',
    'moderate',
    'none',
    1,
    110,
    1, // Queue Enabled!
    2,
    6,
    'approved',
    nowIso
  );

  insertEvent.run(
    'evt_zakir',
    'usr_host',
    'Zakir Khan: Tathastu',
    'An Evening of Storytelling & Stand-up',
    'Comedy',
    'Bengaluru',
    'JLN Auditorium, Indiranagar',
    isoOffset(72),
    isoOffset(75),
    'amber',
    seededLineups.evt_zakir.venue_address,
    seededLineups.evt_zakir.language,
    seededLineups.evt_zakir.age_limit,
    seededLineups.evt_zakir.duration_text,
    seededLineups.evt_zakir.lineup_json,
    'theatre',
    'Intimate theatre special with flexible organizer refund terms up to 24 hours prior and instant verified resale.',
    'flexible',
    'none',
    1,
    115,
    0,
    2,
    8,
    'approved',
    nowIso
  );

  insertEvent.run(
    'evt_jazz',
    'usr_host2',
    'Midnight Vinyl & Jazz',
    'Rooftop Quartet Session under the Skyline',
    'Experiences',
    'Delhi',
    'Mehrauli Terrace Club, New Delhi',
    isoOffset(96),
    isoOffset(100),
    'crimson',
    seededLineups.evt_jazz.venue_address,
    seededLineups.evt_jazz.language,
    seededLineups.evt_jazz.age_limit,
    seededLineups.evt_jazz.duration_text,
    seededLineups.evt_jazz.lineup_json,
    'none',
    'Curated analog listening & live jazz session. Face-value only verified resale (100% cap) and strict organizer refund terms.',
    'strict',
    'none',
    1,
    100,
    0,
    2,
    8,
    'approved',
    nowIso
  );

  insertEvent.run(
    'evt_derby',
    'usr_host2',
    'Mumbai vs Chennai: Night Clash',
    'Floodlit T20 Championship Qualifier',
    'Sports',
    'Mumbai',
    'Wankhede Stadium, Marine Drive',
    isoOffset(60),
    isoOffset(64),
    'cobalt',
    seededLineups.evt_derby.venue_address,
    seededLineups.evt_derby.language,
    seededLineups.evt_derby.age_limit,
    seededLineups.evt_derby.duration_text,
    seededLineups.evt_derby.lineup_json,
    'stadium',
    'Primary inventory is sold out! Join Waitlisting for automatic promotion on cancellations, or grab a guaranteed Verified Resale pass.',
    'strict',
    'none',
    1,
    115,
    1,
    2,
    8,
    'approved',
    nowIso
  );

  insertEvent.run(
    'evt_noir',
    'usr_host',
    'The Midnight Express: Noir',
    '360° Immersive Theatre Walkthrough',
    'Theatre',
    'Pune',
    'Mills Warehouse District, Pune',
    isoOffset(84),
    isoOffset(87),
    'violet',
    seededLineups.evt_noir.venue_address,
    seededLineups.evt_noir.language,
    seededLineups.evt_noir.age_limit,
    seededLineups.evt_noir.duration_text,
    seededLineups.evt_noir.lineup_json,
    'theatre',
    'Organizer listed this show as Non-Refundable, but Platform Admin enforced a 50% Minimum Refund override protecting attendees.',
    'non_refundable',
    'min_50_refund',
    1,
    110,
    0,
    2,
    8,
    'approved',
    nowIso
  );

  insertEvent.run(
    'evt_past',
    'usr_host',
    'Warehouse Electronica 04',
    'Analog Modular & Techno Showcase',
    'Music',
    'Mumbai',
    'Famous Studios, Mahalaxmi',
    isoOffset(-52),
    isoOffset(-46),
    'emerald',
    seededLineups.evt_past.venue_address,
    seededLineups.evt_past.language,
    seededLineups.evt_past.age_limit,
    seededLineups.evt_past.duration_text,
    seededLineups.evt_past.lineup_json,
    'none',
    'Past showcase demonstrating automatic ticket expiration once event hours conclude.',
    'flexible',
    'none',
    0,
    100,
    0,
    2,
    8,
    'approved',
    nowIso
  );

  // Kochi event - backwater electronic music experience
  insertEvent.run(
    'evt_kochi',
    'usr_host2',
    'Cochin Beats: Backwater Electronic',
    'Late Night Dub & Bass',
    'Electronic',
    'Kochi',
    'Fort Kochi Beach shack, Fort Kochi',
    isoOffset(96),
    isoOffset(100),
    'cobalt',
    'Fort Kochi Beach shack, Fort Kochi',
    'English / Hindi',
    '21+ yrs',
    '4h 00m',
    JSON.stringify([
      { name: 'DJ Sanchi', role: 'Headliner' },
      { name: 'Beach Rhythm', role: 'Live Percussion' }
    ]),
    'stadium',
    'Electronic music festival on Fort Kochi beach during moonlight',
    'flexible',
    'none',
    1,
    110,
    1, // Queue enabled
    2,
    6,
    'approved',
    nowIso
  );

  // Ticket Tiers
  const insertTier = db.prepare(
    'INSERT INTO ticket_tiers (id, event_id, name, price, total_qty, available_qty, perks) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );

  insertTier.run('tier_au_ga', 'evt_aurora', 'Floor Standing', 3499, 500, 140, 'Main floor standing + wristband');
  insertTier.run('tier_au_vip', 'evt_aurora', 'Sky Lounge VIP', 7999, 120, 28, 'Elevated deck, fast-track lane & lounge bar');

  insertTier.run('tier_zk_std', 'evt_zakir', 'Balcony Row', 1499, 200, 64, 'Reserved balcony seating');
  insertTier.run('tier_zk_fr', 'evt_zakir', 'Orchestra Front', 2999, 80, 18, 'Rows A-D center stage view');

  insertTier.run('tier_jz_tb', 'evt_jazz', 'Terrace Pass', 1999, 100, 32, 'Includes welcome craft mocktail');
  insertTier.run('tier_jz_vd', 'evt_jazz', 'Vinyl Deck Table', 4499, 24, 6, 'Reserved sunset deck table');

  // Sold out primary tiers for evt_derby
  insertTier.run('tier_db_st', 'evt_derby', 'North Stand', 2499, 400, 0, 'Lower tier stadium seating');
  insertTier.run('tier_db_club', 'evt_derby', 'Pavilion Club', 5999, 100, 0, 'Air-conditioned hospitality box');

  insertTier.run('tier_nr_ga', 'evt_noir', 'Passenger Entry', 2199, 90, 25, 'Interactive 90-minute walkthrough');
  insertTier.run('tier_ps_ga', 'evt_past', 'Warehouse Entry', 1799, 150, 0, 'Archived event');

insertTier.run('tier_kochi_ga', 'evt_kochi', 'Beach Entry', 1499, 300, 120, 'Standing on Fort Kochi beach');

// Pre-seed 4 users waiting in Fair Queue for evt_aurora so a user joining gets #5 & live ETA!
  const insertWl = db.prepare(`
    INSERT INTO waitlist_entries (id, event_id, user_id, mode, status, position_seq, created_at)
    VALUES (?, ?, ?, 'queue', 'WAITING', ?, ?)
  `);
  insertWl.run('wl_seed_1', 'evt_aurora', 'usr_q1', 1, nowIso);
  insertWl.run('wl_seed_2', 'evt_aurora', 'usr_q2', 2, nowIso);
  insertWl.run('wl_seed_3', 'evt_aurora', 'usr_q3', 3, nowIso);
  insertWl.run('wl_seed_4', 'evt_aurora', 'usr_q4', 4, nowIso);

  // Pre-seed Tickets
  const insertTicket = db.prepare(`
    INSERT INTO tickets (
      id, event_id, tier_id, owner_id, original_buyer_id, purchase_price, seat_label,
      qr_secret, transfer_version, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const mkSecret = () => crypto.randomBytes(16).toString('hex');

  // Aarav's active live ticket (Zakir Khan)
  insertTicket.run('tkt_aarav_zakir', 'evt_zakir', 'tier_zk_fr', 'usr_aarav', 'usr_aarav', 2999, 'B4', mkSecret(), 1, 'ACTIVE', nowIso);
  // Aarav's active ticket (Midnight Jazz - ready for resale/cancel testing)
  insertTicket.run('tkt_aarav_jazz', 'evt_jazz', 'tier_jz_tb', 'usr_aarav', 'usr_aarav', 1999, '', mkSecret(), 1, 'ACTIVE', nowIso);
  // Aarav's expired ticket (Past warehouse show)
  insertTicket.run('tkt_aarav_past', 'evt_past', 'tier_ps_ga', 'usr_aarav', 'usr_aarav', 1799, '', mkSecret(), 1, 'EXPIRED', isoOffset(-60));

  // Maya's tickets listed on Verified Resale
  insertTicket.run('tkt_maya_derby', 'evt_derby', 'tier_db_st', 'usr_maya', 'usr_maya', 2499, 'N-12', mkSecret(), 1, 'RESALE_LISTED', nowIso);
  insertTicket.run('tkt_maya_aurora', 'evt_aurora', 'tier_au_vip', 'usr_maya', 'usr_maya', 7999, 'P-04', mkSecret(), 1, 'RESALE_LISTED', nowIso);

  const insertResale = db.prepare(`
    INSERT INTO resale_listings (
      id, ticket_id, event_id, seller_id, asking_price, original_price, platform_fee, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'LISTED', ?)
  `);
  insertResale.run('rsl_derby_1', 'tkt_maya_derby', 'evt_derby', 'usr_maya', 2749, 2499, 137, nowIso);
  insertResale.run('rsl_aurora_1', 'tkt_maya_aurora', 'evt_aurora', 'usr_maya', 8399, 7999, 420, nowIso);

  // Initial audit entries
  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_role, action, target_type, target_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertAudit.run(
    'aud_seed_1',
    'usr_admin',
    'admin',
    'ADMIN_POLICY_OVERRIDE',
    'event',
    'evt_noir',
    JSON.stringify({ override: 'min_50_refund', reason: 'Consumer protection floor applied on non-refundable theatre event' }),
    nowIso
  );
  insertAudit.run(
    'aud_seed_2',
    'usr_host',
    'host',
    'ENABLE_FAIR_QUEUE',
    'event',
    'evt_aurora',
    JSON.stringify({ batchSize: 2, tickSeconds: 6 }),
    nowIso
  );
}
