-- MESSENGER NEXT Phase 1B — PostgreSQL migration (future deploy target)
-- ============================================================
-- Target region (DESIGN ANNOTATION ONLY): Singapore (SG).
-- This file was NOT executed against any real database in Phase 1B:
-- no Supabase/Cloudflare resource was created. It is the forward
-- migration for the Phase 1B design, mirroring
-- db/migrations/002_phase1b_sqlite.sql (same tables/columns/indexes).
-- PostgreSQL 17/18. UUIDv7 via pgcrypto/app-layer (PG18: uuidv7()).
-- ============================================================
-- SET TIME ZONE 'UTC';

-- ---------- 1. Enum extensions ----------
-- conversation_type gains 'saved' (Saved Messages reuse conversations).
ALTER TYPE conversation_type ADD VALUE IF NOT EXISTS 'saved';
-- report_target_type gains bot / sticker_pack placeholders (audit chain unchanged).
ALTER TYPE report_target_type ADD VALUE IF NOT EXISTS 'bot';
ALTER TYPE report_target_type ADD VALUE IF NOT EXISTS 'sticker_pack';

-- ---------- 2. Alter existing tables ----------
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'direct'
  CHECK (kind IN ('direct','group','channel','saved'));
ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS folder_id UUID REFERENCES chat_folders(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS view_count INTEGER NOT NULL DEFAULT 0 CHECK (view_count >= 0);
-- users: NO CHANGE — users.username (CITEXT UNIQUE, 3–32) and
-- users.username_changed_at already exist since Phase 1A.

-- ---------- 3. New tables ----------
CREATE TABLE IF NOT EXISTS channels (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id       UUID NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  title                 TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 64),
  description           TEXT CHECK (description IS NULL OR char_length(description) <= 500),
  username              CITEXT UNIQUE CHECK (username IS NULL OR username ~ '^[a-z][a-z0-9_]{2,31}$'),
  is_public             BOOLEAN NOT NULL DEFAULT TRUE,
  subscriber_count      INTEGER NOT NULL DEFAULT 0 CHECK (subscriber_count >= 0),
  discussion_group_id   UUID REFERENCES conversations(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS channel_subscriptions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id      UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted           BOOLEAN NOT NULL DEFAULT FALSE,
  subscribed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel_id, user_id)
);
CREATE TABLE IF NOT EXISTS chat_folders (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 32),
  icon        TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_system   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS folder_members (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  folder_id       UUID NOT NULL REFERENCES chat_folders(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (folder_id, conversation_id)
);
CREATE TABLE IF NOT EXISTS channel_post_views (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS channels_owner_idx ON channels(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS channels_username_idx ON channels(username);
CREATE INDEX IF NOT EXISTS channel_subs_channel_idx ON channel_subscriptions(channel_id, subscribed_at DESC);
CREATE INDEX IF NOT EXISTS channel_subs_user_idx ON channel_subscriptions(user_id, subscribed_at DESC);
CREATE INDEX IF NOT EXISTS folders_owner_idx ON chat_folders(owner_id, sort_order);
CREATE INDEX IF NOT EXISTS folder_members_folder_idx ON folder_members(folder_id, conversation_id);
CREATE INDEX IF NOT EXISTS channel_post_views_msg_idx ON channel_post_views(message_id, user_id);

-- ---------- 4. Triggers (L1 / D8 fixes) ----------
-- L1: a recalled message must not keep its "edited" mark.
CREATE OR REPLACE FUNCTION fn_messages_recall_clear_edited() RETURNS trigger AS $$
BEGIN
  IF NEW.is_recalled AND NOT OLD.is_recalled THEN
    NEW.is_edited := FALSE;
    NEW.edited_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_messages_recall_clear_edited ON messages;
CREATE TRIGGER trg_messages_recall_clear_edited
BEFORE UPDATE OF is_recalled ON messages
FOR EACH ROW EXECUTE FUNCTION fn_messages_recall_clear_edited();

-- D8/L5: a report snapshot of a recalled message must not leak the
-- internal '{"recalled":true}' placeholder body to reviewers.
-- The snapshot is JSON text; the placeholder appears JSON-escaped inside
-- it as {"recalled":true} with only the quotes escaped, so the pattern
-- is built with chr(92) (backslash) to match exactly.
CREATE OR REPLACE FUNCTION fn_reports_snapshot_sanitize_recalled() RETURNS trigger AS $$
BEGIN
  IF NEW.target_snapshot IS NOT NULL AND NEW.target_snapshot LIKE '%recalled%' THEN
    NEW.target_snapshot := replace(
      NEW.target_snapshot,
      '{' || chr(92) || '"recalled' || chr(92) || '":true}',
      '已撤回'
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_reports_snapshot_sanitize_recalled ON reports;
CREATE TRIGGER trg_reports_snapshot_sanitize_recalled
BEFORE INSERT ON reports
FOR EACH ROW EXECUTE FUNCTION fn_reports_snapshot_sanitize_recalled();

-- ---------- 5. Backfills (idempotent) ----------
UPDATE messages SET is_edited = FALSE, edited_at = NULL WHERE is_recalled AND is_edited;
UPDATE conversations SET kind = CASE WHEN type IN ('direct','group','channel') THEN type ELSE 'direct' END
  WHERE kind = 'direct' AND type IN ('group','channel');
