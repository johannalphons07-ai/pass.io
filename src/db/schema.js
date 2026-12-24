import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Open or initialize the SQLite database with schema and indexes.
 * Passing ':memory:' creates an isolated in-memory database for tests.
 */
export function createDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT,
      role TEXT NOT NULL CHECK (role IN ('user', 'host', 'admin')),
      wallet_balance INTEGER NOT NULL DEFAULT 15000,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL,
      city TEXT NOT NULL,
      venue TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      poster_theme TEXT NOT NULL DEFAULT 'obsidian',
      poster_url TEXT NOT NULL DEFAULT '',
      venue_address TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'English / Hindi',
      age_limit TEXT NOT NULL DEFAULT '16+ yrs',
      duration_text TEXT NOT NULL DEFAULT '3 hrs',
      lineup_json TEXT NOT NULL DEFAULT '[]',
      seat_layout_type TEXT NOT NULL DEFAULT 'none'
        CHECK (seat_layout_type IN ('none', 'theatre', 'stadium')),
      seat_layout_json TEXT NOT NULL DEFAULT '{}',
      description TEXT NOT NULL DEFAULT '',
      cancellation_policy TEXT NOT NULL DEFAULT 'moderate'
        CHECK (cancellation_policy IN ('flexible', 'moderate', 'strict', 'non_refundable')),
      admin_policy_override TEXT NOT NULL DEFAULT 'none'
        CHECK (admin_policy_override IN ('none', 'force_full_refund', 'force_no_refund', 'min_50_refund')),
      resale_enabled INTEGER NOT NULL DEFAULT 1,
      max_resale_markup_pct INTEGER NOT NULL DEFAULT 110,
      queue_enabled INTEGER NOT NULL DEFAULT 0,
      queue_batch_size INTEGER NOT NULL DEFAULT 2,
      queue_tick_seconds INTEGER NOT NULL DEFAULT 8,
      status TEXT NOT NULL DEFAULT 'approved'
        CHECK (status IN ('approved', 'pending', 'suspended', 'cancelled')),
      featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ticket_tiers (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      price INTEGER NOT NULL,
      total_qty INTEGER NOT NULL,
      available_qty INTEGER NOT NULL,
      perks TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS waitlist_entries (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      mode TEXT NOT NULL DEFAULT 'queue' CHECK (mode IN ('queue', 'standby')),
      status TEXT NOT NULL DEFAULT 'WAITING'
        CHECK (status IN ('WAITING', 'ADMITTED', 'COMPLETED', 'EXPIRED', 'LEFT')),
      position_seq INTEGER NOT NULL,
      reservation_token TEXT,
      admitted_at TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_waitlist_event_status
      ON waitlist_entries(event_id, status, position_seq);

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id),
      tier_id TEXT NOT NULL REFERENCES ticket_tiers(id),
      owner_id TEXT NOT NULL REFERENCES users(id),
      original_buyer_id TEXT NOT NULL REFERENCES users(id),
      purchase_price INTEGER NOT NULL,
      seat_label TEXT NOT NULL DEFAULT '',
      qr_secret TEXT NOT NULL,
      transfer_version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'RESALE_LISTED', 'CANCELLED', 'CHECKED_IN', 'EXPIRED')),
      checked_in_at TEXT,
      cancelled_at TEXT,
      refund_amount INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tickets_owner ON tickets(owner_id);
    CREATE INDEX IF NOT EXISTS idx_tickets_event ON tickets(event_id);

    CREATE TABLE IF NOT EXISTS resale_listings (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES tickets(id),
      event_id TEXT NOT NULL REFERENCES events(id),
      seller_id TEXT NOT NULL REFERENCES users(id),
      buyer_id TEXT REFERENCES users(id),
      asking_price INTEGER NOT NULL,
      original_price INTEGER NOT NULL,
      platform_fee INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'LISTED'
        CHECK (status IN ('LISTED', 'SOLD', 'CANCELLED')),
      created_at TEXT NOT NULL,
      sold_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_resale_status ON resale_listings(status, event_id);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);

  const userCols = db.prepare('PRAGMA table_info(users)').all();
  if (!userCols.some((c) => c.name === 'password_hash')) {
    db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT;');
  }

  const eventCols = db.prepare('PRAGMA table_info(events)').all();
  const addEvCol = (name, def) => {
    if (!eventCols.some((c) => c.name === name)) {
      db.exec(`ALTER TABLE events ADD COLUMN ${name} ${def};`);
    }
  };
  addEvCol('poster_url', "TEXT NOT NULL DEFAULT ''");
  addEvCol('venue_address', "TEXT NOT NULL DEFAULT ''");
  addEvCol('language', "TEXT NOT NULL DEFAULT 'English / Hindi'");
  addEvCol('age_limit', "TEXT NOT NULL DEFAULT '16+ yrs'");
  addEvCol('duration_text', "TEXT NOT NULL DEFAULT '3 hrs'");
  addEvCol('lineup_json', "TEXT NOT NULL DEFAULT '[]'");
  addEvCol('seat_layout_type', "TEXT NOT NULL DEFAULT 'none'");
  addEvCol('seat_layout_json', "TEXT NOT NULL DEFAULT '{}'");
  addEvCol('featured', "INTEGER NOT NULL DEFAULT 0");

  const ticketCols = db.prepare('PRAGMA table_info(tickets)').all();
  if (!ticketCols.some((c) => c.name === 'seat_label')) {
    db.exec("ALTER TABLE tickets ADD COLUMN seat_label TEXT NOT NULL DEFAULT '';");
  }

  return db;
}
