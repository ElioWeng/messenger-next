-- MESSENGER NEXT Phase 2 — PostgreSQL migration (future deploy target)
-- ============================================================
-- Target region (DESIGN ANNOTATION ONLY): Singapore (SG).
-- This file was NOT executed against any real database in Phase 2:
-- no Supabase/Cloudflare resource was created. It is the forward
-- migration for the Phase 2 groups design, mirroring
-- db/migrations/003_groups_sqlite.sql (same tables/columns/indexes).
-- PostgreSQL 17/18. UUIDv7 via pgcrypto/app-layer (PG18: uuidv7()).
-- ============================================================
-- SET TIME ZONE 'UTC';

-- ---------- 1. New tables ----------
CREATE TABLE IF NOT EXISTS groups (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id       UUID NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  title                 TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 64),
  description           TEXT CHECK (description IS NULL OR char_length(description) <= 500),
  slow_mode_seconds     INTEGER NOT NULL DEFAULT 0 CHECK (slow_mode_seconds >= 0),
  join_approval         BOOLEAN NOT NULL DEFAULT FALSE,
  invite_code           TEXT UNIQUE,
  invite_code_created_at TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS group_roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id    UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  granted_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS groups_conversation_idx ON groups(conversation_id);
CREATE INDEX IF NOT EXISTS groups_invite_code_idx ON groups(invite_code);
CREATE INDEX IF NOT EXISTS group_roles_group_idx ON group_roles(group_id, user_id);
CREATE INDEX IF NOT EXISTS group_roles_user_idx ON group_roles(user_id, role);

-- ---------- 2. Notes (no existing-table changes) ----------
-- * conversations: NO CHANGE — type/kind 'group' already exist.
-- * conversation_members: NO CHANGE — role owner/admin/member already exists;
--   the groups service mirrors group_roles into conversation_members.
-- * messages / message_receipts: NO CHANGE — group messages reuse them.
--
-- ---------- 3. Field semantics (placeholders, Phase 2) ----------
-- * slow_mode_seconds: stored only, no rate limiting enforced in Phase 2.
-- * join_approval = TRUE: invite-code join returns 202 pending_approval;
--   no approval queue / approve endpoint in Phase 2 (placeholder).
-- * invite_code: local random token, never a third-party short link.
-- * 200-member cap: enforced in the service layer via the shared
--   GROUP_MAX_MEMBERS = 200 rule, not a DB constraint. 200,000-member
--   supergroups are explicitly OUT of scope for Phase 2.
