import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Temp DB for the whole file (set before importing db modules).
// Demo seeds Alice/Bob/Charlie in data/messenger-next.db are untouched.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-test-calls-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.OUTBOX_DIR = path.join(tmpDir, 'outbox');

let users: typeof import('../src/lib/users');
let dbMod: typeof import('../src/lib/db');
let calls: typeof import('../src/lib/calls');
let signaling: typeof import('../src/lib/signaling');

beforeAll(async () => {
  users = await import('../src/lib/users');
  dbMod = await import('../src/lib/db');
  calls = await import('../src/lib/calls');
  signaling = await import('../src/lib/signaling');
  dbMod.getDb();
  // Apply the canonical 005 migration file itself (not just the runtime
  // ensure path) so the file's DDL is what the test exercises.
  const sql = fs.readFileSync(path.join(process.cwd(), 'db/migrations/005_calls_sqlite.sql'), 'utf8');
  dbMod.getDb().exec(sql);
});

afterAll(() => {
  dbMod.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function mkUser(tag: string) {
  return users.createUser({
    email: `${tag}@test.local`,
    username: `${tag}_t`,
    password: 'TestPass123',
    displayName: `${tag} T`,
    verified: true,
  });
}

function mkFriends(aTag: string, bTag: string) {
  const a = mkUser(aTag);
  const b = mkUser(bTag);
  const d = dbMod.getDb();
  const now = new Date().toISOString();
  const stmt = d.prepare(
    `INSERT INTO contacts (id, user_id, contact_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
  );
  // uuidv7 via the ids helper (imported lazily to keep the top static).
  stmt.run(`c-${aTag}-${bTag}-a`, a.id, b.id, now, now);
  stmt.run(`c-${aTag}-${bTag}-b`, b.id, a.id, now, now);
  const convId = users.getOrCreateDirect(a.id, b.id);
  return { a, b, convId };
}

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).message;
  }
}

function statusOf(fn: () => unknown): number | null {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as { status?: number }).status ?? -1;
  }
}

describe('005 迁移：calls 表', () => {
  it('迁移文件建出 calls 表，字段与 CHECK 约束齐全', () => {
    const cols = dbMod.getDb().prepare(`PRAGMA table_info(calls)`).all() as { name: string }[];
    const names = cols.map((c) => c.name);
    for (const col of ['id', 'conversation_id', 'caller_id', 'callee_id', 'type', 'status', 'started_at', 'ended_at', 'duration_seconds', 'created_at']) {
      expect(names).toContain(col);
    }
    const sql = (dbMod.getDb().prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='calls'`).get() as { sql: string }).sql;
    expect(sql).toContain(`'ringing', 'ongoing', 'ended', 'missed', 'declined'`);
    expect(sql).toContain(`'audio', 'video'`);
  });
  it('迁移可重复执行（IF NOT EXISTS）', () => {
    const sql = fs.readFileSync(path.join(process.cwd(), 'db/migrations/005_calls_sqlite.sql'), 'utf8');
    expect(() => dbMod.getDb().exec(sql)).not.toThrow();
  });
});

describe('发起通话：鉴权与成员校验', () => {
  it('好友之间可发起 audio 通话，初始 ringing', () => {
    const { a, b, convId } = mkFriends('c1a', 'c1b');
    const call = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id, type: 'audio' });
    expect(call.status).toBe('ringing');
    expect(call.type).toBe('audio');
    expect(call.caller_id).toBe(a.id);
    expect(call.callee_id).toBe(b.id);
    expect(call.duration_seconds).toBe(0);
  });
  it('非会话成员呼叫：403 NOT_MEMBER', () => {
    const { a, b, convId } = mkFriends('c2a', 'c2b');
    const outsider = mkUser('c2outsider');
    expect(statusOf(() => calls.createCall(outsider.id, { conversation_id: convId, callee_id: b.id }))).toBe(403);
    expect(codeOf(() => calls.createCall(outsider.id, { conversation_id: convId, callee_id: b.id }))).toBe('NOT_MEMBER');
    // 被叫方不是会话成员：同样 403
    expect(codeOf(() => calls.createCall(a.id, { conversation_id: convId, callee_id: outsider.id }))).toBe('NOT_MEMBER');
  });
  it('非好友呼叫：403 NOT_FRIENDS（同为会话成员但无 contacts 行）', () => {
    const a = mkUser('c3a');
    const b = mkUser('c3b');
    const convId = users.getOrCreateDirect(a.id, b.id); // 同会话，无好友关系
    expect(statusOf(() => calls.createCall(a.id, { conversation_id: convId, callee_id: b.id }))).toBe(403);
    expect(codeOf(() => calls.createCall(a.id, { conversation_id: convId, callee_id: b.id }))).toBe('NOT_FRIENDS');
  });
  it('呼叫自己：400；非法 type：400；群会话：400 NOT_DIRECT', () => {
    const { a, b, convId } = mkFriends('c4a', 'c4b');
    expect(codeOf(() => calls.createCall(a.id, { conversation_id: convId, callee_id: a.id }))).toBe('BAD_REQUEST');
    expect(codeOf(() => calls.createCall(a.id, { conversation_id: convId, callee_id: b.id, type: 'pigeon' }))).toBe('INVALID_TYPE');
    // 建一个 group 会话并呼叫 -> NOT_DIRECT
    const d = dbMod.getDb();
    const now = new Date().toISOString();
    d.prepare(`INSERT INTO conversations (id, type, created_by, created_at, updated_at) VALUES ('grp-c4', 'group', ?, ?, ?)`).run(a.id, now, now);
    expect(codeOf(() => calls.createCall(a.id, { conversation_id: 'grp-c4', callee_id: b.id }))).toBe('NOT_DIRECT');
  });
  it('忙线：被叫方已有 ringing 通话时再呼叫 -> 409 CALL_BUSY', () => {
    const { a, b, convId } = mkFriends('c5a', 'c5b');
    const c = mkUser('c5c');
    calls.createCall(a.id, { conversation_id: convId, callee_id: b.id, type: 'video' });
    // c 与 b 建会话+好友，再呼叫忙线中的 b
    const d = dbMod.getDb();
    const now = new Date().toISOString();
    d.prepare(`INSERT INTO contacts (id, user_id, contact_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run('c5-c-b', c.id, b.id, now, now);
    d.prepare(`INSERT INTO contacts (id, user_id, contact_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run('c5-b-c', b.id, c.id, now, now);
    const conv2 = users.getOrCreateDirect(c.id, b.id);
    expect(statusOf(() => calls.createCall(c.id, { conversation_id: conv2, callee_id: b.id }))).toBe(409);
    expect(codeOf(() => calls.createCall(c.id, { conversation_id: conv2, callee_id: b.id }))).toBe('CALL_BUSY');
  });
});

describe('状态机：ringing -> ongoing -> ended / missed / declined', () => {
  it('接听：ringing -> ongoing，started_at 置位；只有被叫方可接听', () => {
    const { a, b, convId } = mkFriends('s1a', 's1b');
    const call = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    expect(codeOf(() => calls.acceptCall(call.id, a.id))).toBe('NOT_CALLEE');
    const accepted = calls.acceptCall(call.id, b.id);
    expect(accepted.status).toBe('ongoing');
    expect(accepted.started_at).not.toBeNull();
  });
  it('拒接：ringing -> declined；再接听 -> 409 INVALID_STATE', () => {
    const { a, b, convId } = mkFriends('s2a', 's2b');
    const call = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    const declined = calls.declineCall(call.id, b.id);
    expect(declined.status).toBe('declined');
    expect(declined.ended_at).not.toBeNull();
    expect(codeOf(() => calls.acceptCall(call.id, b.id))).toBe('INVALID_STATE');
  });
  it('挂断：ongoing -> ended，duration_seconds >= 0；重复挂断幂等', () => {
    const { a, b, convId } = mkFriends('s3a', 's3b');
    const call = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    calls.acceptCall(call.id, b.id);
    const ended = calls.endCall(call.id, a.id);
    expect(ended.status).toBe('ended');
    expect(ended.duration_seconds).toBeGreaterThanOrEqual(0);
    expect(ended.ended_at).not.toBeNull();
    const again = calls.endCall(call.id, a.id);
    expect(again.status).toBe('ended');
  });
  it('主叫方振铃中取消：ringing -> ended（duration 0）；被叫方振铃中挂断：ringing -> declined', () => {
    const { a, b, convId } = mkFriends('s4a', 's4b');
    const c1 = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    expect(calls.endCall(c1.id, a.id).status).toBe('ended');
    const c2 = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    expect(calls.endCall(c2.id, b.id).status).toBe('declined');
  });
  it('30 秒无人接听 -> missed（sweeper）；未超时不标记', () => {
    const { a, b, convId } = mkFriends('s5a', 's5b');
    const fresh = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    expect(calls.markMissedCalls()).toBe(0);
    expect(calls.getCall(fresh.id)!.status).toBe('ringing');
    // 把 created_at 推回 31 秒前再扫
    dbMod.getDb().prepare(`UPDATE calls SET created_at = ? WHERE id = ?`).run(
      new Date(Date.now() - 31 * 1000).toISOString(), fresh.id,
    );
    expect(calls.markMissedCalls()).toBe(1);
    expect(calls.getCall(fresh.id)!.status).toBe('missed');
  });
  it('非法流转一律 409：ended 不能再 accept/decline/end 成别的状态', () => {
    const { a, b, convId } = mkFriends('s6a', 's6b');
    const call = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    calls.acceptCall(call.id, b.id);
    calls.endCall(call.id, b.id);
    expect(codeOf(() => calls.declineCall(call.id, b.id))).toBe('INVALID_STATE');
    expect(codeOf(() => calls.acceptCall(call.id, b.id))).toBe('INVALID_STATE');
  });
  it('非参与方操作：403 NOT_PARTICIPANT；不存在的通话：404', () => {
    const { a, b, convId } = mkFriends('s7a', 's7b');
    const call = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    const outsider = mkUser('s7outsider');
    expect(statusOf(() => calls.acceptCall(call.id, outsider.id))).toBe(403);
    expect(statusOf(() => calls.endCall('no-such-call', a.id))).toBe(404);
  });
});

describe('通话记录写入与查询', () => {
  it('ended / missed / declined 均落库，listCalls 按时间倒序返回双方记录', () => {
    const { a, b, convId } = mkFriends('h1a', 'h1b');
    const c1 = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    calls.acceptCall(c1.id, b.id);
    calls.endCall(c1.id, b.id);
    const c2 = calls.createCall(b.id, { conversation_id: convId, callee_id: a.id });
    calls.declineCall(c2.id, a.id);
    const mine = calls.listCalls(a.id);
    expect(mine.length).toBe(2);
    expect(mine[0].created_at >= mine[1].created_at).toBe(true);
    expect(new Set(mine.map((c) => c.status))).toEqual(new Set(['ended', 'declined']));
    const s = calls.serializeCall(mine[0], a.id);
    expect(s.peer_id).toBe(b.id);
    expect(typeof s.peer_name).toBe('string');
  });
});

describe('信令校验（src/lib/signaling.ts）', () => {
  it('合法 offer 通过校验并返回对端；非法 SDP 被拒 400 BAD_SDP', () => {
    const { a, b, convId } = mkFriends('g1a', 'g1b');
    const call = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id, type: 'video' });
    const ok = signaling.validateSignal(a.id, 'call.offer', {
      call_id: call.id, conversation_id: convId, sdp: { type: 'offer', sdp: 'v=0\r\n...' },
    });
    expect(ok.peerId).toBe(b.id);
    expect(codeOf(() => signaling.validateSignal(a.id, 'call.offer', { call_id: call.id, sdp: { type: 'offer' } }))).toBe('BAD_SDP');
  });
  it('非参与方发信令：403；已结束通话发信令：409；生命周期事件走 WS：400 USE_REST', () => {
    const { a, b, convId } = mkFriends('g2a', 'g2b');
    const call = calls.createCall(a.id, { conversation_id: convId, callee_id: b.id });
    const outsider = mkUser('g2outsider');
    expect(codeOf(() => signaling.validateSignal(outsider.id, 'call.offer', { call_id: call.id, sdp: { type: 'offer', sdp: 'v=0' } }))).toBe('NOT_PARTICIPANT');
    expect(codeOf(() => signaling.validateSignal(a.id, 'call.accept', { call_id: call.id }))).toBe('USE_REST');
    expect(codeOf(() => signaling.validateSignal(a.id, 'call.end', { call_id: call.id }))).toBe('USE_REST');
    calls.declineCall(call.id, b.id);
    expect(codeOf(() => signaling.validateSignal(a.id, 'call.ice', { call_id: call.id, candidate: null }))).toBe('INVALID_STATE');
  });
  it('ICE 配置只有公开 STUN，没有 TURN（本地无中继）', () => {
    expect(signaling.ICE_SERVERS).toEqual([{ urls: 'stun:stun.l.google.com:19302' }]);
    const text = JSON.stringify(signaling.RTC_CONFIG);
    expect(text).not.toMatch(/turn:/i);
    expect(text).not.toMatch(/credential|username/i);
  });
  it('call.* 事件表包含任务要求的 8 个事件', () => {
    for (const e of ['call.offer', 'call.answer', 'call.ice', 'call.ring', 'call.accept', 'call.decline', 'call.end', 'call.busy']) {
      expect(signaling.CALL_SIGNAL_EVENTS).toContain(e);
    }
  });
});
