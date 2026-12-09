-- MESSENGER NEXT Phase 2 — SQLite migration (local dev only)
-- ============================================================
-- Adds basic group chat (super-group foundation, ≤200 members):
-- groups + group_roles. Conversations reuse the existing model
-- (conversations type='group', kind='group'); group members are
-- conversation_members rows (role mirrored) so the existing
-- /api/conversations/[id]/messages route works for group messages
-- without changes.
--
-- IDEMPOTENCY: all statements are CREATE TABLE / INDEX IF NOT EXISTS,
-- safe to re-run. The idempotent application path is
-- applyGroupsMigration() in src/lib/groups.ts, which runs the same
-- CREATE TABLE IF NOT EXISTS statements and is called lazily by the
-- groups service (ensureGroupsSchema) — db.ts was NOT edited by the
-- Phase 2 groups developer (see INTEGRATION_NOTES_GROUPS.md for the
-- one-line wiring the coordinator may add to getDb()).
-- This file was NOT executed raw against the production demo DB;
-- tests use a temp DB. No real cloud resource is created here.
--
-- Target future deploy region (design annotation only, NO real DB created):
-- Singapore (SG).

PRAGMA foreign_keys = ON;

-- ---------- 1. New tables ----------
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 64),
  description TEXT CHECK (description IS NULL OR length(description) <= 500),
  slow_mode_seconds INTEGER NOT NULL DEFAULT 0 CHECK (slow_mode_seconds >= 0),
  join_approval INTEGER NOT NULL DEFAULT 0,
  invite_code TEXT UNIQUE,
  invite_code_created_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS group_roles (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL,
  UNIQUE (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS groups_conversation_idx ON groups(conversation_id);
CREATE INDEX IF NOT EXISTS groups_invite_code_idx ON groups(invite_code);
CREATE INDEX IF NOT EXISTS group_roles_group_idx ON group_roles(group_id, user_id);
CREATE INDEX IF NOT EXISTS group_roles_user_idx ON group_roles(user_id, role);

-- ---------- 2. Notes (no existing-table changes) ----------
-- * conversations: NO CHANGE — type/kind 'group' already exist since Phase 1A.
-- * conversation_members: NO CHANGE — role owner/admin/member already exists;
--   the groups service mirrors group_roles into conversation_members so
--   isMember() and message receipts keep working for groups.
-- * messages / message_receipts: NO CHANGE — group messages reuse them;
--   sendMessage() already creates one receipt per other member.
--
-- ---------- 3. Field semantics (placeholders, Phase 2) ----------
-- * slow_mode_seconds: stored only. No rate limiting is enforced in
--   Phase 2 (the messages route is shared and owned outside groups);
--   a value > 0 is a placeholder for Phase 3 enforcement.
-- * join_approval = 1: joining via invite code does NOT add the user;
--   the API returns 202 { pending_approval: true }. There is no
--   approval queue / approve endpoint in Phase 2 (placeholder).
-- * invite_code: local random token (crypto, base64url), never a
--   third-party short link. Rotating it invalidates the old link.
-- * 200-member cap: enforced in the service layer via
--   rules.ts canAddGroupMember() (GROUP_MAX_MEMBERS = 200); it is a
--   row-count check, not a DB constraint. 200,000-member supergroups
--   are explicitly OUT of scope for Phase 2.
