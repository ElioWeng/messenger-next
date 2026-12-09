-- MESSENGER NEXT Phase 1B — SQLite migration (local dev only)
-- ============================================================
-- Upgrades a Phase 1A database (db/migrations/001_init_sqlite.sql) to
-- Phase 1B: channels, folders, pin/mute/archive, @username, Saved
-- Messages, channel post view counting, recall/report-snapshot fixes.
--
-- IDEMPOTENCY: the statements marked IF NOT EXISTS are safe to re-run.
-- The five ALTER TABLE ADD COLUMN statements and the two table rebuilds
-- (conversations / reports CHECK changes — SQLite cannot ALTER a CHECK)
-- are run-once in raw SQL. The idempotent application path is
-- applyPhase1BMigration() in src/lib/db.ts, which runs on every getDb()
-- and checks PRAGMA table_info / sqlite_master before each step; it
-- performs exactly the steps below and is safe to re-run.
-- This file was applied to the local dev DB via that runner (see the
-- Phase 1B report); it was NOT executed raw against a live database.
--
-- Target future deploy region (design annotation only, NO real DB created):
-- Singapore (SG). No PostgreSQL/Supabase resource is created here.

PRAGMA foreign_keys = ON;

-- ---------- 1. New tables ----------
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 64),
  description TEXT CHECK (description IS NULL OR length(description) <= 500),
  username TEXT UNIQUE COLLATE NOCASE CHECK (username IS NULL OR length(username) BETWEEN 3 AND 32),
  is_public INTEGER NOT NULL DEFAULT 1,
  subscriber_count INTEGER NOT NULL DEFAULT 0 CHECK (subscriber_count >= 0),
  discussion_group_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_subscriptions (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted INTEGER NOT NULL DEFAULT 0,
  subscribed_at TEXT NOT NULL,
  UNIQUE (channel_id, user_id)
);
CREATE TABLE IF NOT EXISTS chat_folders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 32),
  icon TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folder_members (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES chat_folders(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (folder_id, conversation_id)
);
CREATE TABLE IF NOT EXISTS channel_post_views (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at TEXT NOT NULL,
  UNIQUE (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS channels_owner_idx ON channels(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS channels_username_idx ON channels(username);
CREATE INDEX IF NOT EXISTS channel_subs_channel_idx ON channel_subscriptions(channel_id, subscribed_at DESC);
CREATE INDEX IF NOT EXISTS channel_subs_user_idx ON channel_subscriptions(user_id, subscribed_at DESC);
CREATE INDEX IF NOT EXISTS folders_owner_idx ON chat_folders(owner_id, sort_order);
CREATE INDEX IF NOT EXISTS folder_members_folder_idx ON folder_members(folder_id, conversation_id);
CREATE INDEX IF NOT EXISTS channel_post_views_msg_idx ON channel_post_views(message_id, user_id);

-- ---------- 2. Alter existing tables (run once; guarded by the runner) ----------
-- conversations: add kind (new column) — the 'saved' type CHECK change
-- needs the rebuild in §3 below, which already includes kind.
-- ALTER TABLE conversations ADD COLUMN kind TEXT NOT NULL DEFAULT 'direct'
--   CHECK (kind IN ('direct','group','channel','saved'));
ALTER TABLE conversation_members ADD COLUMN pinned_at TEXT;
ALTER TABLE conversation_members ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_members ADD COLUMN archived_at TEXT;
ALTER TABLE conversation_members ADD COLUMN folder_id TEXT;
ALTER TABLE messages ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0;
-- users: NO CHANGE — users.username (UNIQUE, 3–32) and
-- users.username_changed_at already exist since Phase 1A.

-- ---------- 3. Rebuild conversations (type CHECK gains 'saved') ----------
-- Run only if sqlite_master sql for conversations lacks 'saved'.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE conversations__phase1b_new (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('direct','group','channel','saved','system')),
  kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct','group','channel','saved')),
  group_id TEXT,
  channel_id TEXT,
  title TEXT,
  last_message_id TEXT,
  last_message_at TEXT,
  last_message_preview TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO conversations__phase1b_new
  (id, type, kind, group_id, channel_id, title, last_message_id, last_message_at,
   last_message_preview, created_by, created_at, updated_at)
  SELECT id, type,
    CASE WHEN type IN ('direct','group','channel') THEN type ELSE 'direct' END,
    group_id, channel_id, title, last_message_id, last_message_at,
    last_message_preview, created_by, created_at, updated_at
  FROM conversations;
DROP TABLE conversations;
ALTER TABLE conversations__phase1b_new RENAME TO conversations;
COMMIT;
PRAGMA foreign_keys = ON;

-- ---------- 4. Rebuild reports (target_type CHECK gains 'bot','sticker_pack') ----------
-- Run only if sqlite_master sql for reports lacks 'sticker_pack'.
-- Audit chain unchanged: scoring / review flow is untouched.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE reports__phase1b_new (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('user','message','group','channel','bot','sticker_pack')),
  target_id TEXT NOT NULL,
  target_snapshot TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('spam','harassment','violence','pornography','fraud','illegal','other')),
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewing','resolved','rejected')),
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_note TEXT,
  action TEXT CHECK (action IN ('dismiss','hide_temporarily','approve_manual_review','ban_user','remove_content')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO reports__phase1b_new
  (id, reporter_id, target_type, target_id, target_snapshot, reason, description,
   status, reviewed_by, reviewed_at, review_note, action, created_at, updated_at)
  SELECT id, reporter_id, target_type, target_id, target_snapshot, reason, description,
   status, reviewed_by, reviewed_at, review_note, action, created_at, updated_at
  FROM reports;
DROP TABLE reports;
ALTER TABLE reports__phase1b_new RENAME TO reports;
CREATE INDEX IF NOT EXISTS reports_status_idx ON reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS reports_target_idx ON reports(target_type, target_id, created_at DESC);
COMMIT;
PRAGMA foreign_keys = ON;

-- ---------- 5. Triggers (L1 / D8 fixes) ----------
CREATE TRIGGER IF NOT EXISTS trg_messages_recall_clear_edited
AFTER UPDATE OF is_recalled ON messages WHEN NEW.is_recalled = 1
BEGIN
  UPDATE messages SET is_edited = 0, edited_at = NULL WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_reports_snapshot_sanitize_recalled
AFTER INSERT ON reports WHEN NEW.target_snapshot LIKE '%recalled%'
BEGIN
  UPDATE reports SET target_snapshot = replace(
    NEW.target_snapshot,
    '{' || char(92) || char(34) || 'recalled' || char(92) || char(34) || ':true}',
    '已撤回'
  ) WHERE id = NEW.id;
END;

-- ---------- 6. Backfills (idempotent) ----------
UPDATE messages SET is_edited = 0, edited_at = NULL WHERE is_recalled = 1 AND is_edited = 1;
UPDATE conversations SET kind = CASE WHEN type IN ('direct','group','channel') THEN type ELSE 'direct' END
  WHERE kind = 'direct' AND type IN ('group','channel');
