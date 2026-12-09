import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uuidv7 } from '../src/lib/ids';

// K5 回归：频道帖子读取的服务端订阅门（UI 有门、API 无门的修复）。
// 规则：公开与私密频道一律只允许频道主 / 会话管理员 / 订阅者读帖；
// 未订阅者 canReadChannel 为 false，路由层据此返回 403 NOT_SUBSCRIBER，
// 不返回帖子内容与频道标题。is_public 只决定“能否直接订阅”，不决定读权限。
// Temp DB for the whole file (set before importing db modules).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-test-chgate-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.OUTBOX_DIR = path.join(tmpDir, 'outbox');

let users: typeof import('../src/lib/users');
let dbMod: typeof import('../src/lib/db');
let ch: typeof import('../src/lib/channels');

beforeAll(async () => {
  users = await import('../src/lib/users');
  dbMod = await import('../src/lib/db');
  ch = await import('../src/lib/channels');
  dbMod.getDb();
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

describe('K5 频道读门 canReadChannel', () => {
  it('公开频道：未订阅者不可读；订阅者可读；频道主可读', () => {
    const owner = mkUser('gate1o');
    const sub = mkUser('gate1s');
    const stranger = mkUser('gate1x');
    const c = ch.createChannel(owner.id, { title: '公开门', is_public: true });
    expect(ch.canReadChannel(c.id, stranger.id)).toBe(false);
    expect(ch.canReadChannel(c.id, owner.id)).toBe(true);
    ch.subscribeChannel(c.id, sub.id);
    expect(ch.canReadChannel(c.id, sub.id)).toBe(true);
    expect(ch.canReadChannel(c.id, stranger.id)).toBe(false);
  });

  it('公开频道：取消订阅后立即不可读', () => {
    const owner = mkUser('gate2o');
    const sub = mkUser('gate2s');
    const c = ch.createChannel(owner.id, { title: '退订门', is_public: true });
    ch.subscribeChannel(c.id, sub.id);
    expect(ch.canReadChannel(c.id, sub.id)).toBe(true);
    ch.unsubscribeChannel(c.id, sub.id);
    expect(ch.canReadChannel(c.id, sub.id)).toBe(false);
  });

  it('会话管理员（非订阅者）可读；普通会话成员不可读', () => {
    const owner = mkUser('gate3o');
    const admin = mkUser('gate3a');
    const member = mkUser('gate3m');
    const c = ch.createChannel(owner.id, { title: '管理员门', is_public: true });
    const d = dbMod.getDb();
    const now = new Date().toISOString();
    for (const [u, role] of [
      [admin, 'admin'],
      [member, 'member'],
    ] as const) {
      d.prepare(
        `INSERT INTO conversation_members (id, conversation_id, user_id, role, joined_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(uuidv7(), c.conversation_id, u.id, role, now, now, now);
    }
    expect(ch.canReadChannel(c.id, admin.id)).toBe(true);
    expect(ch.canReadChannel(c.id, member.id)).toBe(false);
  });

  it('私密频道：订阅者（公开时订阅、后转私密）仍可读；未订阅者不可读', () => {
    const owner = mkUser('gate4o');
    const sub = mkUser('gate4s');
    const stranger = mkUser('gate4x');
    const c = ch.createChannel(owner.id, { title: '私密门', is_public: true });
    ch.subscribeChannel(c.id, sub.id);
    ch.updateChannel(c.id, owner.id, { is_public: false });
    expect(ch.canReadChannel(c.id, sub.id)).toBe(true);
    expect(ch.canReadChannel(c.id, stranger.id)).toBe(false);
    expect(ch.canReadChannel(c.id, owner.id)).toBe(true);
  });

  it('不存在的频道不可读', () => {
    const u = mkUser('gate5u');
    expect(ch.canReadChannel('no-such-channel', u.id)).toBe(false);
  });
});
