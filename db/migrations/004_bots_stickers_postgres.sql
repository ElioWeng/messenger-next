-- MESSENGER NEXT Phase 2 — PostgreSQL migration (future deploy target)
-- ============================================================
-- Target region (DESIGN ANNOTATION ONLY): Singapore (SG).
-- This file was NOT executed against any real database in Phase 2:
-- no Supabase/Cloudflare resource was created. It is the forward
-- migration mirroring db/migrations/004_bots_stickers_sqlite.sql
-- (same tables/columns/indexes).
-- PostgreSQL 17/18. UUIDv7 via pgcrypto/app-layer (PG18: uuidv7()).
-- ============================================================
-- SET TIME ZONE 'UTC';

-- ---------- 1. New tables ----------
CREATE TABLE IF NOT EXISTS bots (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  username      CITEXT NOT NULL UNIQUE
                CHECK (char_length(username) BETWEEN 3 AND 32 AND username LIKE '%bot'),
  token_hash    TEXT NOT NULL,
  description   TEXT CHECK (description IS NULL OR char_length(description) <= 500),
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bot_commands (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id      UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  command     TEXT NOT NULL CHECK (command ~ '^/[a-z0-9_]+$'),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 1 AND 200),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (bot_id, command)
);
CREATE TABLE IF NOT EXISTS sticker_packs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 64),
  short_name  CITEXT NOT NULL UNIQUE CHECK (char_length(short_name) BETWEEN 3 AND 32),
  is_official BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stickers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id     UUID NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  file_key    TEXT NOT NULL,
  emoji       TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_sticker_packs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_id       UUID NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  installed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, pack_id)
);
CREATE INDEX IF NOT EXISTS bots_owner_idx ON bots(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bots_user_idx ON bots(user_id);
CREATE INDEX IF NOT EXISTS bot_commands_bot_idx ON bot_commands(bot_id, command);
CREATE INDEX IF NOT EXISTS sticker_packs_owner_idx ON sticker_packs(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sticker_packs_short_name_idx ON sticker_packs(short_name);
CREATE INDEX IF NOT EXISTS stickers_pack_idx ON stickers(pack_id, sort_order);
CREATE INDEX IF NOT EXISTS user_sticker_packs_user_idx ON user_sticker_packs(user_id, installed_at DESC);

-- ---------- 2. Alter messages ----------
-- via_bot_id / sticker_id: NULL for ordinary messages. messages.type
-- CHECK already includes 'sticker' (Phase 1A design), no rebuild needed.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS via_bot_id UUID REFERENCES bots(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS sticker_id UUID REFERENCES stickers(id) ON DELETE SET NULL;
