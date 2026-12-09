-- MESSENGER NEXT Phase 2 — PostgreSQL migration (future deploy target)
-- ============================================================
-- Target region (DESIGN ANNOTATION ONLY): Singapore (SG).
-- This file was NOT executed against any real database in Phase 2:
-- no Supabase/Cloudflare resource was created. It is the forward
-- migration for the Phase 2 calls design, mirroring
-- db/migrations/005_calls_sqlite.sql (same table/columns/indexes).
-- PostgreSQL 17/18. UUIDv7 via pgcrypto/app-layer (PG18: uuidv7()).
-- ============================================================
-- SET TIME ZONE 'UTC';

-- ---------- 1. calls table ----------
-- Status machine (enforced in src/lib/calls.ts):
--   ringing -> ongoing -> ended
--   ringing -> declined (callee rejects)
--   ringing -> ended    (caller cancels before answer; duration 0)
--   ringing -> missed   (30s ring timeout sweeper)
CREATE TABLE IF NOT EXISTS calls (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  caller_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  callee_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type            TEXT NOT NULL CHECK (type IN ('audio', 'video')),
  status          TEXT NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'ongoing', 'ended', 'missed', 'declined')),
  started_at      TIMESTAMPTZ,
  ended_at        TIMESTAMPTZ,
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (caller_id <> callee_id)
);
CREATE INDEX IF NOT EXISTS calls_conv_idx ON calls(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_caller_idx ON calls(caller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_callee_idx ON calls(callee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_live_idx ON calls(callee_id, status) WHERE status IN ('ringing', 'ongoing');
CREATE INDEX IF NOT EXISTS calls_updated_idx ON calls(updated_at);

-- ---------- 2. Notes (no data change) ----------
-- * Signalling (SDP offer/answer, ICE candidates) is ephemeral and NOT
--   stored; only the call lifecycle is persisted here.
-- * Media is P2P (DTLS-SRTP transport encryption). No E2EE claim.
-- * STUN only: stun:stun.l.google.com:19302 (public, no account/key).
--   No TURN is configured locally; cross-NAT relay is UNVERIFIED.
