import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ApiError } from '../src/lib/channels';

// Temp DB for the whole file (set before importing db modules). 不动
// data/messenger-next.db 里的 Alice/Bob/Charlie 演示种子。
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-test-chstats-'));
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
    password: 'DemoPass123',
    displayName: `${tag} T`,
    verified: true,
  });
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
    return (e as ApiError).status ?? null;
  }
}

/** 建一个有 2 帖、2 订阅者的频道；s1 看过两帖、s2 只看过第 1 帖。
 *  同一临时库内各用例须用不同 tag（用户名唯一），故 suffix 由调用方传入。 */
let fixtureSeq = 0;
function fixture() {
  const sfx = `f${fixtureSeq++}`;
  const owner = mkUser(`st_owner_${sfx}`);
  const s1 = mkUser(`st_sub1_${sfx}`);
  const s2 = mkUser(`st_sub2_${sfx}`);
  const stranger = mkUser(`st_stranger_${sfx}`);
  const c = ch.createChannel(owner.id, { title: '统计频道' });
  ch.subscribeChannel(c.id, s1.id);
  ch.subscribeChannel(c.id, s2.id);
  const p1 = ch.postToChannel(c.id, owner.id, { body: '第一帖' }).message;
  const p2 = ch.postToChannel(c.id, owner.id, { body: '第二帖' }).message;
  expect(ch.recordChannelView(p1.id, s1.id).view_count).toBe(1);
  expect(ch.recordChannelView(p2.id, s1.id).view_count).toBe(1);
  expect(ch.recordChannelView(p1.id, s2.id).view_count).toBe(2);
  return { owner, s1, s2, stranger, c, p1, p2 };
}

describe('频道统计聚合 getChannelStats', () => {
  it('订阅数 / 帖子总数 / 总浏览 / 帖均浏览聚合正确', () => {
    const { owner, c } = fixture();
    const s = ch.getChannelStats(c.id, owner.id);
    expect(s.channel_id).toBe(c.id);
    expect(s.title).toBe('统计频道');
    expect(s.subscriber_count).toBe(2);
    expect(s.post_count).toBe(2);
    expect(s.total_views).toBe(3);
    expect(s.avg_views_per_post).toBe(1.5);
    expect(s.trend).toHaveLength(7);
  });

  it('趋势：今天有 3 次浏览（去重表行数），其余 6 天为 0（零填充）', () => {
    const { owner, c } = fixture();
    const s = ch.getChannelStats(c.id, owner.id);
    const today = new Date().toISOString().slice(0, 10);
    const todayRow = s.trend.find((d) => d.date === today);
    expect(todayRow?.views).toBe(3);
    expect(s.trend.filter((d) => d.date !== today).every((d) => d.views === 0)).toBe(true);
    expect(s.trend[6].date).toBe(today);
  });

  it('撤回帖不计入帖子总数与总浏览；空频道帖均浏览为 0', () => {
    const owner = mkUser('st_recall');
    const sub = mkUser('st_recall2');
    const c = ch.createChannel(owner.id, { title: '撤回频道' });
    ch.subscribeChannel(c.id, sub.id);
    const p = ch.postToChannel(c.id, owner.id, { body: '会被撤回' }).message;
    expect(ch.recordChannelView(p.id, sub.id).view_count).toBe(1);
    dbMod.getDb().prepare(`UPDATE messages SET is_recalled = 1 WHERE id = ?`).run(p.id);
    const s = ch.getChannelStats(c.id, owner.id);
    expect(s.post_count).toBe(0);
    expect(s.total_views).toBe(0);
    expect(s.avg_views_per_post).toBe(0);
    const empty = ch.createChannel(owner.id, { title: '空频道' });
    const s2 = ch.getChannelStats(empty.id, owner.id);
    expect(s2.post_count).toBe(0);
    expect(s2.avg_views_per_post).toBe(0);
  });

  it('订阅数取实时 COUNT：退订后统计立即下降', () => {
    const { owner, s1, c } = fixture();
    expect(ch.getChannelStats(c.id, owner.id).subscriber_count).toBe(2);
    ch.unsubscribeChannel(c.id, s1.id);
    expect(ch.getChannelStats(c.id, owner.id).subscriber_count).toBe(1);
  });

  it('非管理员 403 FORBIDDEN（订阅者与路人均不可见）；频道不存在 404', () => {
    const { s1, stranger, c } = fixture();
    expect(statusOf(() => ch.getChannelStats(c.id, s1.id))).toBe(403);
    expect(codeOf(() => ch.getChannelStats(c.id, s1.id))).toBe('FORBIDDEN');
    expect(statusOf(() => ch.getChannelStats(c.id, stranger.id))).toBe(403);
    expect(statusOf(() => ch.getChannelStats('no-such-channel', s1.id))).toBe(404);
  });

  it('管理员包含频道主与会话 admin 成员；仅订阅者不是管理员', () => {
    const { owner, s1, c } = fixture();
    expect(ch.isChannelAdmin(c.id, owner.id)).toBe(true);
    expect(ch.isChannelAdmin(c.id, s1.id)).toBe(false);
  });
});

describe('订阅 / 退订幂等（统计口径依赖）', () => {
  it('重复订阅只计 1 次；重复退订第二次 was_subscribed=false，计数不变', () => {
    const owner = mkUser('st_idem1');
    const sub = mkUser('st_idem2');
    const c = ch.createChannel(owner.id, { title: '幂等频道' });
    const r1 = ch.subscribeChannel(c.id, sub.id);
    expect(r1).toEqual({ subscribed: true, deduped: false, subscriber_count: 1 });
    const r2 = ch.subscribeChannel(c.id, sub.id);
    expect(r2.deduped).toBe(true);
    expect(r2.subscriber_count).toBe(1);
    const u1 = ch.unsubscribeChannel(c.id, sub.id);
    expect(u1).toEqual({ subscribed: false, was_subscribed: true, subscriber_count: 0 });
    const u2 = ch.unsubscribeChannel(c.id, sub.id);
    expect(u2.was_subscribed).toBe(false);
    expect(u2.subscriber_count).toBe(0);
    expect(ch.getChannel(c.id)!.subscriber_count).toBe(0);
  });
});

describe('归档字段返回 listUserConversations（Phase 2 根治）', () => {
  it('每行返回 is_archived: boolean；归档后为 true，取消后为 false', () => {
    const a = mkUser('st_arch1');
    const b = mkUser('st_arch2');
    const conv = users.getOrCreateDirect(a.id, b.id);
    const before = ch.listUserConversations(a.id).find((x) => x.id === conv);
    expect(before).toBeDefined();
    expect(before!.is_archived).toBe(false);
    expect(ch.toggleArchive(conv, a.id).is_archived).toBe(true);
    const after = ch.listUserConversations(a.id).find((x) => x.id === conv);
    expect(after!.is_archived).toBe(true);
    expect(ch.toggleArchive(conv, a.id).is_archived).toBe(false);
    expect(ch.listUserConversations(a.id).find((x) => x.id === conv)!.is_archived).toBe(false);
  });

  it('?archived 过滤：true 只返回已归档，false 只返回未归档', () => {
    const a = mkUser('st_arch3');
    const b = mkUser('st_arch4');
    const c1 = users.getOrCreateDirect(a.id, b.id);
    const peer2 = mkUser('st_arch5');
    const c2 = users.getOrCreateDirect(a.id, peer2.id);
    ch.toggleArchive(c1, a.id);
    const onlyArchived = ch.listUserConversations(a.id, { archived: true }).map((x) => x.id as string);
    expect(onlyArchived).toContain(c1);
    expect(onlyArchived).not.toContain(c2);
    const onlyActive = ch.listUserConversations(a.id, { archived: false }).map((x) => x.id as string);
    expect(onlyActive).toContain(c2);
    expect(onlyActive).not.toContain(c1);
    const all = ch.listUserConversations(a.id).map((x) => x.id as string);
    expect(all).toContain(c1);
    expect(all).toContain(c2);
  });

  it('归档是“成员视角”：A 归档不影响 B 的列表字段', () => {
    const a = mkUser('st_arch6');
    const b = mkUser('st_arch7');
    const conv = users.getOrCreateDirect(a.id, b.id);
    ch.toggleArchive(conv, a.id);
    expect(ch.listUserConversations(a.id).find((x) => x.id === conv)!.is_archived).toBe(true);
    expect(ch.listUserConversations(b.id).find((x) => x.id === conv)!.is_archived).toBe(false);
  });

  it('列表仍返回未读数与 1v1 peer（搬移后无回归）', () => {
    const a = mkUser('st_arch8');
    const b = mkUser('st_arch9');
    const conv = users.getOrCreateDirect(a.id, b.id);
    const row = ch.listUserConversations(a.id).find((x) => x.id === conv)!;
    expect(row.unread_count).toBe(0);
    expect((row.peer as { display_name: string }).display_name).toBe('st_arch9 T');
  });
});
