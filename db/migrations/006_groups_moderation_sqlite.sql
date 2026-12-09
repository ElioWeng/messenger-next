-- MESSENGER NEXT — SQLite migration 006 (local dev only)
-- ============================================================
-- Group moderation (2026-11-13 fix): admin delete-any-message,
-- member mute, and the join-approval queue.
--   group_mutes: one row per muted member (muted_until NULL = indefinite;
--     expired rows count as unmuted).
--   group_join_requests: one pending row per (group, user); an admin
--     approves (adds the member, 200-cap applies) or rejects it.
--
-- IDEMPOTENCY: all statements are CREATE TABLE / INDEX IF NOT EXISTS,
-- safe to re-run. The idempotent application path is
-- applyGroupsMigration() in src/lib/groups.ts (GROUPS_SCHEMA_SQL),
-- called lazily by the groups service (ensureGroupsSchema).
-- This file was NOT executed raw against the production demo DB;
-- tests use a temp DB. No real cloud resource is created here.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS group_mutes (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  muted_at TEXT NOT NULL,
  muted_until TEXT,
  UNIQUE (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_mutes_group_idx ON group_mutes(group_id, user_id);

CREATE TABLE IF NOT EXISTS group_join_requests (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS group_join_requests_pending_idx
  ON group_join_requests(group_id, user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS group_join_requests_group_idx ON group_join_requests(group_id, status);

-- Notes (no existing-table changes):
-- * messages: NO CHANGE — admin delete hard-deletes the row + its
--   receipts (attachments.message_id is ON DELETE SET NULL) and the
--   service rebuilds the conversation snapshot if it pointed at the
--   deleted message.
-- * group_roles: NO CHANGE — mute is a separate table so muting never
--   touches roles; an admin cannot mute the owner, and only the owner
--   can mute another admin (enforced in groups.ts).
