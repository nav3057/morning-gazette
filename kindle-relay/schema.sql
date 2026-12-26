-- Morning Gazette Kindle Relay — Cloudflare D1 (SQLite) Schema
-- Apply locally:  npx wrangler d1 execute morning-gazette-kindle --local --file=schema.sql
-- Apply remotely: npx wrangler d1 execute morning-gazette-kindle --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS subscribers (
  id TEXT PRIMARY KEY,
  kindle_email TEXT NOT NULL,
  owner_email TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  delivery_hour INTEGER NOT NULL DEFAULT 7,
  blueprint_json TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  verify_code TEXT NOT NULL,
  verify_attempts INTEGER NOT NULL DEFAULT 0,
  manage_token TEXT NOT NULL,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  last_sent_date TEXT,
  last_sent_at TEXT,
  send_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  verified_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_subscribers_kindle_email
  ON subscribers(kindle_email);

CREATE INDEX IF NOT EXISTS idx_subscribers_verified_hour
  ON subscribers(verified, delivery_hour);

CREATE INDEX IF NOT EXISTS idx_subscribers_unsubscribe_token
  ON subscribers(unsubscribe_token);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  window_start_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mock_deliveries (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  filename TEXT NOT NULL,
  epub_bytes INTEGER NOT NULL,
  epub_base64 TEXT NOT NULL,
  verify_code TEXT,
  sent_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mock_deliveries_sub_sent
  ON mock_deliveries(subscriber_id, sent_at DESC);
