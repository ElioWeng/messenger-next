// Phase 2 service layer: 1v1 voice/video calls (local P2P WebRTC).
// Pure DB operations on better-sqlite3 (local only); route handlers in
// app/api/calls/* translate ApiError into HTTP statuses.
//
// Design (follows Phase 0 WEBRTC_ANALYSIS.md §9 + Telegram plan §5.3):
// - Signalling and media are separate. SDP offer/answer + ICE candidates
//   are ephemeral: relayed over the WS hub (server.js call.* branches)
//   and NEVER stored. Only the call lifecycle is persisted in `calls`.
// - Persist-first for lifecycle: POST /api/calls creates the ringing row,
//   then the server.js 500ms poller fans it out as 'call.ring'
//   (same mechanism as message.new / channel.post).
// - Auth + membership: every operation checks the actor is a participant
//   of the call AND a member of its (direct, 1v1) conversation, and that
//   caller/callee are friends (contacts row). Non-member / non-friend
//   calls are rejected 403. Group/channel conversations: 400 NOT_DIRECT
//   (multi-party calls are Phase 4, not this phase).
// - Media is P2P DTLS-SRTP (transport encryption). No E2EE claim anywhere:
//   UI keeps "传输加密，端到端加密建设中".
// - STUN only (see signaling.ts): stun:stun.l.google.com:19302, public,
//   no account/key. No TURN is configured locally; cross-NAT relay is
//   UNVERIFIED — never claim otherwise.

import { getDb, audit } from './db';
import { uuidv7, nowIso } from './ids';
import { ApiError } from './channels';
export { ApiError };
import { isMember } from './chat';
import { areFriends, isBlockedBetween } from './users';

export const RING_TIMEOUT_MS = 30 * 1000; // unanswered ringing call -> missed
export const MAX_CALL_HISTORY = 50;

export type CallType = 'audio' | 'video';
export type CallStatus = 'ringing' | 'ongoing' | 'ended' | 'missed' | 'declined';

export interface CallRow {
  id: string;
  conversation_id: string;
  caller_id: string;
  callee_id: string;
  type: CallType;
  status: CallStatus;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number;
  created_at: string;
  updated_at: string;
}

const CALLS_TABLE_SQL = `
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
`;

/** Idempotent runtime path (mirrors Phase 1B applyPhase1BMigration):
 *  creates the calls table if missing. Safe to call on every use.
 *  Canonical DDL lives in db/migrations/005_calls_sqlite.sql; adding the
 *  same DDL to src/lib/db.ts SCHEMA_SQL is a coordinator follow-up
 *  (db.ts is not owned by this workstream). */
export function ensureCallsTable(): void {
  getDb().exec(CALLS_TABLE_SQL);
}

function fail(message: string, status = 400, code = 'BAD_REQUEST'): never {
  throw new ApiError(message, status, code);
}

/** Allowed status transitions. Anything else is a 409 INVALID_STATE. */
export const CALL_TRANSITIONS: Record<CallStatus, CallStatus[]> = {
  ringing: ['ongoing', 'declined', 'ended', 'missed'],
  ongoing: ['ended'],
  ended: [],
  missed: [],
  declined: [],
};

export function assertTransition(from: CallStatus, to: CallStatus): void {
  if (!CALL_TRANSITIONS[from].includes(to)) {
    fail(`通话状态 ${from} 不能转为 ${to}`, 409, 'INVALID_STATE');
  }
}

export function getCall(id: string): CallRow | undefined {
  ensureCallsTable();
  return getDb().prepare('SELECT * FROM calls WHERE id = ?').get(id) as CallRow | undefined;
}

/** The other participant of a call (caller <-> callee). */
export function otherParty(call: CallRow, userId: string): string | null {
  if (call.caller_id === userId) return call.callee_id;
  if (call.callee_id === userId) return call.caller_id;
  return null;
}

export function isParticipant(call: CallRow, userId: string): boolean {
  return call.caller_id === userId || call.callee_id === userId;
}

function requireParticipant(call: CallRow | undefined, userId: string): CallRow {
  if (!call) fail('通话不存在', 404, 'NOT_FOUND');
  if (!isParticipant(call, userId)) fail('不是该通话的参与方', 403, 'NOT_PARTICIPANT');
  return call;
}

/** A live (ringing/ongoing) call involving this user, excluding one call id.
 *  Used for the busy guard (WS offer relay + REST create). */
export function findLiveCallForUser(userId: string, excludeCallId?: string): CallRow | undefined {
  ensureCallsTable();
  const row = getDb()
    .prepare(
      `SELECT * FROM calls WHERE (caller_id = ? OR callee_id = ?) AND status IN ('ringing','ongoing')
       AND (? IS NULL OR id <> ?) ORDER BY created_at DESC LIMIT 1`,
    )
    .get(userId, userId, excludeCallId ?? null, excludeCallId ?? null) as CallRow | undefined;
  return row;
}

function displayName(userId: string): string | null {
  const r = getDb().prepare('SELECT display_name FROM user_profiles WHERE user_id = ?').get(userId) as
    | { display_name: string }
    | undefined;
  return r?.display_name ?? null;
}

export function serializeCall(c: CallRow, viewerId: string): Record<string, unknown> {
  const peerId = otherParty(c, viewerId);
  return {
    id: c.id,
    conversation_id: c.conversation_id,
    caller_id: c.caller_id,
    callee_id: c.callee_id,
    type: c.type,
    status: c.status,
    started_at: c.started_at,
    ended_at: c.ended_at,
    duration_seconds: c.duration_seconds,
    is_caller: c.caller_id === viewerId,
    peer_id: peerId,
    peer_name: peerId ? displayName(peerId) : null,
    caller_name: displayName(c.caller_id),
    callee_name: displayName(c.callee_id),
    created_at: c.created_at,
    updated_at: c.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Create / lifecycle
// ---------------------------------------------------------------------------
export function createCall(
  callerId: string,
  input: { conversation_id: string; callee_id: string; type?: string },
): CallRow {
  ensureCallsTable();
  const type = input.type ?? 'audio';
  if (type !== 'audio' && type !== 'video') fail('通话类型须为 audio 或 video', 400, 'INVALID_TYPE');
  const conversationId = String(input.conversation_id ?? '');
  const calleeId = String(input.callee_id ?? '');
  if (!conversationId || !calleeId) fail('conversation_id 与 callee_id 必填', 400, 'BAD_REQUEST');
  if (calleeId === callerId) fail('不能呼叫自己', 400, 'BAD_REQUEST');

  const d = getDb();
  const conv = d.prepare('SELECT id, type FROM conversations WHERE id = ?').get(conversationId) as
    | { id: string; type: string }
    | undefined;
  if (!conv) fail('会话不存在', 404, 'NOT_FOUND');
  // 1v1 only: group/channel calls are Phase 4 (multi-party), not Phase 2.
  if (conv.type !== 'direct') fail('仅支持 1v1 会话通话', 400, 'NOT_DIRECT');
  // Membership (403) before friendship (403): both are enforced, and the
  // code distinguishes them so a client can tell which check failed.
  if (!isMember(conversationId, callerId)) fail('不是该会话成员', 403, 'NOT_MEMBER');
  if (!isMember(conversationId, calleeId)) fail('对方不是该会话成员', 403, 'NOT_MEMBER');
  if (!d.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(calleeId))
    fail('对方用户不存在或未激活', 404, 'PEER_NOT_FOUND');
  if (!areFriends(callerId, calleeId)) fail('须先成为好友才能发起通话', 403, 'NOT_FRIENDS');
  if (isBlockedBetween(callerId, calleeId)) fail('对方已拉黑或被拉黑，无法通话', 403, 'BLOCKED');
  // Busy: either side already in a live call.
  if (findLiveCallForUser(calleeId)) fail('对方正在通话中', 409, 'CALL_BUSY');
  if (findLiveCallForUser(callerId)) fail('你正在另一通通话中', 409, 'CALL_BUSY');

  const now = nowIso();
  const id = uuidv7();
  d.prepare(
    `INSERT INTO calls (id, conversation_id, caller_id, callee_id, type, status, started_at, ended_at, duration_seconds, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'ringing', NULL, NULL, 0, ?, ?)`,
  ).run(id, conversationId, callerId, calleeId, type, now, now);
  audit('call_start', callerId, { call_id: id, type, callee_id: calleeId }, 'call', id);
  return getCall(id)!;
}

/** Callee accepts: ringing -> ongoing, started_at = now. */
export function acceptCall(callId: string, userId: string): CallRow {
  ensureCallsTable();
  const call = requireParticipant(getCall(callId), userId);
  if (call.callee_id !== userId) fail('只有被叫方可接听', 403, 'NOT_CALLEE');
  assertTransition(call.status, 'ongoing');
  const now = nowIso();
  getDb()
    .prepare(`UPDATE calls SET status = 'ongoing', started_at = ?, updated_at = ? WHERE id = ?`)
    .run(now, now, callId);
  audit('call_accept', userId, { call_id: callId }, 'call', callId);
  return getCall(callId)!;
}

/** Callee declines: ringing -> declined. */
export function declineCall(callId: string, userId: string): CallRow {
  ensureCallsTable();
  const call = requireParticipant(getCall(callId), userId);
  if (call.callee_id !== userId) fail('只有被叫方可拒接', 403, 'NOT_CALLEE');
  assertTransition(call.status, 'declined');
  const now = nowIso();
  getDb()
    .prepare(`UPDATE calls SET status = 'declined', ended_at = ?, updated_at = ? WHERE id = ?`)
    .run(now, now, callId);
  audit('call_decline', userId, { call_id: callId }, 'call', callId);
  return getCall(callId)!;
}

/** Hang up / cancel.
 *  ongoing -> ended (duration from started_at, in whole seconds).
 *  ringing -> ended (caller cancels before answer; duration 0).
 *  ringing + called by the callee is a decline — use declineCall instead;
 *  endCall from the callee while ringing is treated as a decline too, so
 *  a single hangup button works for both sides (documented behaviour).
 *  Already terminal (ended/missed/declined): idempotent, returns the row. */
export function endCall(callId: string, userId: string): CallRow {
  ensureCallsTable();
  const call = requireParticipant(getCall(callId), userId);
  if (call.status === 'ended' || call.status === 'missed' || call.status === 'declined') {
    return call;
  }
  const now = nowIso();
  const d = getDb();
  if (call.status === 'ringing') {
    if (userId === call.callee_id) {
      d.prepare(`UPDATE calls SET status = 'declined', ended_at = ?, updated_at = ? WHERE id = ?`).run(now, now, callId);
      audit('call_decline', userId, { call_id: callId, via: 'end' }, 'call', callId);
    } else {
      d.prepare(`UPDATE calls SET status = 'ended', ended_at = ?, updated_at = ? WHERE id = ?`).run(now, now, callId);
      audit('call_cancel', userId, { call_id: callId }, 'call', callId);
    }
    return getCall(callId)!;
  }
  // ongoing -> ended
  assertTransition(call.status, 'ended');
  const startedMs = call.started_at ? new Date(call.started_at).getTime() : Date.now();
  const duration = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
  d.prepare(
    `UPDATE calls SET status = 'ended', ended_at = ?, duration_seconds = ?, updated_at = ? WHERE id = ?`,
  ).run(now, duration, now, callId);
  audit('call_end', userId, { call_id: callId, duration_seconds: duration }, 'call', callId);
  return getCall(callId)!;
}

/** Ring-timeout sweeper (server.js, every 10s): ringing calls older than
 *  RING_TIMEOUT_MS (30s) become 'missed'. Returns the number marked. */
export function markMissedCalls(nowMs: number = Date.now()): number {
  ensureCallsTable();
  const d = getDb();
  const cutoff = new Date(nowMs - RING_TIMEOUT_MS).toISOString();
  const rows = d
    .prepare(`SELECT id FROM calls WHERE status = 'ringing' AND created_at < ?`)
    .all(cutoff) as { id: string }[];
  if (rows.length === 0) return 0;
  const now = new Date(nowMs).toISOString();
  const stmt = d.prepare(`UPDATE calls SET status = 'missed', ended_at = ?, updated_at = ? WHERE id = ?`);
  for (const r of rows) stmt.run(now, now, r.id);
  return rows.length;
}

/** Call history for one user (as caller or callee), newest first. */
export function listCalls(userId: string, limit = MAX_CALL_HISTORY): CallRow[] {
  ensureCallsTable();
  const n = Math.min(MAX_CALL_HISTORY, Math.max(1, limit));
  return getDb()
    .prepare(
      `SELECT * FROM calls WHERE caller_id = ? OR callee_id = ? ORDER BY created_at DESC LIMIT ?`,
    )
    .all(userId, userId, n) as CallRow[];
}

/** Call history within one conversation (participant only). */
export function listCallsForConversation(conversationId: string, userId: string, limit = MAX_CALL_HISTORY): CallRow[] {
  ensureCallsTable();
  if (!isMember(conversationId, userId)) fail('不是该会话成员', 403, 'NOT_MEMBER');
  const n = Math.min(MAX_CALL_HISTORY, Math.max(1, limit));
  return getDb()
    .prepare(`SELECT * FROM calls WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?`)
    .all(conversationId, n) as CallRow[];
}
