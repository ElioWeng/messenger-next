-- MESSENGER NEXT Phase 2 — SQLite migration (local dev only)
-- ============================================================
-- Adds the `calls` table for 1v1 voice/video calls (local P2P WebRTC).
-- Mirrors db/migrations/005_calls_postgres.sql (same table/columns/indexes).
--
-- IDEMPOTENCY: CREATE TABLE / INDEX IF NOT EXISTS are safe to re-run.
-- The idempotent application path is ensureCallsTable() in
-- src/lib/calls.ts, which runs the same DDL on first use and is safe to
-- re-run (CREATE TABLE IF NOT EXISTS). The canonical inclusion of this
-- DDL in src/lib/db.ts SCHEMA_SQL is a coordinator follow-up (db.ts is
-- not owned by the Phase 2 calls workstream); until then the runtime
-- path above creates the table on demand.
-- This file was NOT executed raw against the production dev DB
-- (data/messenger-next.db) — demo seeds Alice/Bob/Charlie untouched.
-- No real cloud resource, no TURN/SFU service, no account, no cost.

PRAGMA foreign_keys = ON;

-- ---------- 1. calls table ----------
-- One row per call attempt. Status machine (enforced in src/lib/calls.ts):
--   ringing -> ongoing -> ended
--   ringing -> declined (callee rejects)
--   ringing -> ended    (caller cancels before answer; duration 0)
--   ringing -> missed   (30s ring timeout sweeper, server.js)
-- No other transitions are valid; the service layer rejects them 409.
-- type: audio = voice only, video = voice + camera.
-- started_at is set on accept (ringing -> ongoing); ended_at on any
-- terminal status; duration_seconds is computed on end (ongoing only).
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  callee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('audio', 'video')),
  status TEXT NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'ongoing', 'ended', 'missed', 'declined')),
  started_at TEXT,
  ended_at TEXT,
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (caller_id <> callee_id)
);
CREATE INDEX IF NOT EXISTS calls_conv_idx ON calls(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_caller_idx ON calls(caller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_callee_idx ON calls(callee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_live_idx ON calls(callee_id, status) WHERE status IN ('ringing', 'ongoing');
CREATE INDEX IF NOT EXISTS calls_updated_idx ON calls(updated_at);

-- ---------- 2. Notes (no data change) ----------
-- * Signalling (SDP offer/answer, ICE candidates) is ephemeral: it is
--   relayed over the WS hub (server.js call.* branches) and NOT stored.
--   Only the lifecycle (ring/accept/decline/end/missed) is persisted here.
-- * Media is P2P (DTLS-SRTP transport encryption). No E2EE claim:
--   the UI keeps "传输加密，端到端加密建设中".
-- * STUN only: stun:stun.l.google.com:19302 (public, no account/key).
--   No TURN is configured locally; cross-NAT relay is UNVERIFIED.
