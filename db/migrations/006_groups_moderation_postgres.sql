-- MESSENGER NEXT — PostgreSQL migration 006 (parity file only)
-- ============================================================
-- Group moderation (2026-11-13 fix): admin delete-any-message,
-- member mute, and the join-approval queue. Mirrors
-- db/migrations/006_groups_moderation_sqlite.sql (same tables/columns/
-- indexes). This file is NOT executed against any live Postgres
-- (no Postgres exists in this project); the SQLite file is the live one.
-- No real cloud resource is created here.

CREATE TABLE IF NOT EXISTS group_mutes (
  id            UUID PRIMARY KEY,
  group_id      UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  muted_at      TIMESTAMPTZ NOT NULL,
  muted_until   TIMESTAMPTZ,
  UNIQUE (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_mutes_group_idx ON group_mutes(group_id, user_id);

CREATE TABLE IF NOT EXISTS group_join_requests (
  id          UUID PRIMARY KEY,
  group_id    UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at  TIMESTAMPTZ NOT NULL,
  decided_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  decided_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS group_join_requests_pending_idx
  ON group_join_requests(group_id, user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS group_join_requests_group_idx ON group_join_requests(group_id, status);
