-- MESSENGER NEXT Phase 2 — SQLite migration (local dev only)
-- ============================================================
-- Adds Bot basics (Mock) + sticker basics:
--   bots, bot_commands, sticker_packs, stickers, user_sticker_packs
--   messages.via_bot_id, messages.sticker_id
--
-- IDEMPOTENCY: CREATE TABLE / INDEX IF NOT EXISTS are safe to re-run.
-- The two ALTER TABLE ADD COLUMN statements on messages are run-once in
-- raw SQL. The idempotent application path is ensureBotsStickersSchema()
-- in src/lib/bots.ts (called lazily by the bots/stickers service layer),
-- which checks PRAGMA table_info / sqlite_master before each step and
-- performs exactly the steps below. The canonical wiring into
-- src/lib/db.ts (an applyPhase2Migration() call inside getDb(), mirroring
-- applyPhase1BMigration) is left to the Phase 2 coordinator — see
-- BOTS_REPORT.md §集成说明 — because db.ts is shared with parallel work.
-- This file was NOT executed raw against the demo database; the demo DB
-- (Alice/Bob/Charlie seeds) is untouched.
--
-- No Telegram API is called; no Telegram/LINE sticker material is used.
-- Sticker files are original SVGs under public/stickers/ (see
-- STICKERS_REPORT.md for the compliance statement).

PRAGMA foreign_keys = ON;

-- ---------- 1. New tables ----------
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(username) BETWEEN 3 AND 32 AND username LIKE '%bot'),
  token_hash TEXT NOT NULL,
  description TEXT CHECK (description IS NULL OR length(description) <= 500),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_commands (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  command TEXT NOT NULL CHECK (command GLOB '/[a-z0-9_]*'),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL,
  UNIQUE (bot_id, command)
);
CREATE TABLE IF NOT EXISTS sticker_packs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 64),
  short_name TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(short_name) BETWEEN 3 AND 32),
  is_official INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stickers (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  file_key TEXT NOT NULL,
  emoji TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_sticker_packs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_id TEXT NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  installed_at TEXT NOT NULL,
  UNIQUE (user_id, pack_id)
);
CREATE INDEX IF NOT EXISTS bots_owner_idx ON bots(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bots_user_idx ON bots(user_id);
CREATE INDEX IF NOT EXISTS bot_commands_bot_idx ON bot_commands(bot_id, command);
CREATE INDEX IF NOT EXISTS sticker_packs_owner_idx ON sticker_packs(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sticker_packs_short_name_idx ON sticker_packs(short_name);
CREATE INDEX IF NOT EXISTS stickers_pack_idx ON stickers(pack_id, sort_order);
CREATE INDEX IF NOT EXISTS user_sticker_packs_user_idx ON user_sticker_packs(user_id, installed_at DESC);

-- ---------- 2. Alter messages (run once; guarded by the runner) ----------
-- via_bot_id: which Bot sent this message (NULL = ordinary message).
-- sticker_id: which sticker this message carries (NULL = not a sticker).
-- messages.type CHECK already includes 'sticker' since Phase 1A, so no
-- table rebuild is needed.
ALTER TABLE messages ADD COLUMN via_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN sticker_id TEXT REFERENCES stickers(id) ON DELETE SET NULL;

-- ---------- 3. Backfill (idempotent) ----------
-- No backfill needed: new columns default to NULL (ordinary messages).
