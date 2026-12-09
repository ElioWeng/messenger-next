import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uuidv7 } from '../src/lib/ids';

// Use a temp DB file for the whole file (set before importing db modules).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.OUTBOX_DIR = path.join(tmpDir, 'outbox');

let users: typeof import('../src/lib/users');
let chat: typeof import('../src/lib/chat');
let dbMod: typeof import('../src/lib/db');
let auth: typeof import('../src/lib/auth');

beforeAll(async () => {
  users = await import('../src/lib/users');
  chat = await import('../src/lib/chat');
  dbMod = await import('../src/lib/db');
  auth = await import('../src/lib/auth');
  dbMod.getDb();
});

afterAll(() => {
  dbMod.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('SQLite 集成：用户 / 好友 / 消息', () => {
  it('注册两个用户，Messenger ID 唯一且格式正确', () => {
    const a = users.createUser({ email: 'a@test.local', username: 'alice_t', password: 'DemoPass123', displayName: 'Alice T', verified: true });
    const b = users.createUser({ email: 'b@test.local', username: 'bob_t', password: 'DemoPass123', displayName: 'Bob T', verified: true });
    expect(a.public_id).toMatch(/^MN[0-9]{8}$/);
    expect(b.public_id).toMatch(/^MN[0-9]{8}$/);
    expect(a.public_id).not.toBe(b.public_id);
    expect(a.id).not.toBe(b.id);
  });

  it('好友双向建联系人 + 1v1 会话复用', () => {
    const d = dbMod.getDb();
    const a = users.findUserByEmail('a@test.local')!;
    const b = users.findUserByEmail('b@test.local')!;
    const now = new Date().toISOString();
    const stmt = d.prepare('INSERT INTO contacts (id, user_id, contact_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
    stmt.run(uuidv7(), a.id, b.id, now, now);
    stmt.run(uuidv7(), b.id, a.id, now, now);
    expect(users.areFriends(String(a.id), String(b.id))).toBe(true);
    const c1 = users.getOrCreateDirect(String(a.id), String(b.id));
    const c2 = users.getOrCreateDirect(String(b.id), String(a.id));
    expect(c1).toBe(c2);
  });

  it('发送消息幂等：同一 client_message_id 只存一条', () => {
    const a = users.findUserByEmail('a@test.local')!;
    const b = users.findUserByEmail('b@test.local')!;
    const conv = users.getOrCreateDirect(String(a.id), String(b.id));
    const clientId = 'test-client-id-001';
    const first = chat.sendMessage({ conversationId: conv, senderId: String(a.id), clientMessageId: clientId, type: 'text', body: 'hello' });
    const second = chat.sendMessage({ conversationId: conv, senderId: String(a.id), clientMessageId: clientId, type: 'text', body: 'hello' });
    expect(first.deduped).toBe(false);
    expect(second.deduped).toBe(true);
    expect(second.message.id).toBe(first.message.id);
    const count = dbMod.getDb().prepare('SELECT count(*) AS n FROM messages WHERE client_message_id = ?').get(clientId) as { n: number };
    expect(count.n).toBe(1);
    expect(chat.isMember(conv, String(b.id))).toBe(true);
    // Receipt row exists for the peer.
    const receipts = dbMod.getDb().prepare('SELECT count(*) AS n FROM message_receipts WHERE message_id = ?').get(first.message.id) as { n: number };
    expect(receipts.n).toBe(1);
  });

  it('会话 access/refresh 轮换与重用检测', () => {
    const a = users.findUserByEmail('a@test.local')!;
    const tokens = auth.createSession(String(a.id));
    const verified = auth.verifyAccessToken(tokens.accessToken);
    expect(verified?.id).toBe(String(a.id));
    const rotated = auth.rotateRefreshToken(tokens.refreshToken);
    expect(rotated.ok).toBe(true);
    // Old refresh token reuse => all sessions revoked.
    const reuse = auth.rotateRefreshToken(tokens.refreshToken);
    expect(reuse.ok).toBe(false);
    expect(auth.verifyAccessToken(tokens.accessToken)).toBeNull();
  });

  it('待验证用户：普通校验拒绝，allowPending 允许（邮箱验证死锁回归）', () => {
    const u = users.createUser({ email: 'pending@test.local', username: 'pending_t', password: 'DemoPass123', displayName: 'Pending T' });
    const tokens = auth.createSession(u.id);
    expect(auth.verifyAccessToken(tokens.accessToken)).toBeNull();
    const allowed = auth.verifyAccessToken(tokens.accessToken, { allowPending: true });
    expect(allowed?.id).toBe(u.id);
  });

  it('拉黑后 isBlockedBetween 为真', () => {
    const d = dbMod.getDb();
    const a = users.findUserByEmail('a@test.local')!;
    const b = users.findUserByEmail('b@test.local')!;
    d.prepare('INSERT INTO blocks (id, blocker_id, blocked_id, created_at) VALUES (?, ?, ?, ?)').run(
      uuidv7(),
      a.id,
      b.id,
      new Date().toISOString(),
    );
    expect(users.isBlockedBetween(String(a.id), String(b.id))).toBe(true);
  });
});
