import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uuidv7, nowIso } from '../src/lib/ids';
import { canAddGroupMember, GROUP_MAX_MEMBERS } from '../src/lib/rules';
import type { ApiError } from '../src/lib/channels';

// Temp DB for the whole file (set before importing db modules).
// The demo seed (Alice/Bob/Charlie) is NOT touched: this DB is a temp file.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-test-groups-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.OUTBOX_DIR = path.join(tmpDir, 'outbox');

let users: typeof import('../src/lib/users');
let chat: typeof import('../src/lib/chat');
let dbMod: typeof import('../src/lib/db');
let g: typeof import('../src/lib/groups');

beforeAll(async () => {
  users = await import('../src/lib/users');
  chat = await import('../src/lib/chat');
  dbMod = await import('../src/lib/db');
  g = await import('../src/lib/groups');
  dbMod.getDb();
});

afterAll(() => {
  dbMod.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

let userSeq = 0;

function mkUser(tag: string) {
  return users.createUser({
    email: `${tag}@test.local`,
    username: `${tag}_t`,
    password: 'DemoPass123',
    displayName: `${tag} T`,
    verified: true,
  });
}

/** Fast bulk user insert (raw SQL, no bcrypt): for the 200-cap test only.
 *  createUser() with bcrypt cost 12 would take ~1 min for 200 users. */
function mkUserRowFast(): string {
  userSeq += 1;
  const id = uuidv7();
  const now = nowIso();
  const d = dbMod.getDb();
  const publicId = `MN9${String(1000000 + userSeq).slice(0, 7)}`;
  d.prepare(
    `INSERT INTO users (id, public_id, email, username, password_hash, status, email_verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'x', 'active', ?, ?, ?)`,
  ).run(id, publicId, `bulk${userSeq}@test.local`, `bulk${userSeq}_t`, now, now, now);
  d.prepare(
    `INSERT INTO user_profiles (user_id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
  ).run(id, `Bulk ${userSeq}`, now, now);
  return id;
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

describe('建群', () => {
  it('创建群组：会话 kind=group，创建者为 owner，成员数为 1', () => {
    const owner = mkUser('grp1');
    const grp = g.createGroup(owner.id, { title: '周末爬山', description: '爬山小队' });
    expect(grp.title).toBe('周末爬山');
    expect(grp.slow_mode_seconds).toBe(0);
    expect(grp.join_approval).toBe(0);
    const conv = dbMod.getDb().prepare('SELECT type, kind FROM conversations WHERE id = ?').get(grp.conversation_id) as {
      type: string; kind: string;
    };
    expect(conv.type).toBe('group');
    expect(conv.kind).toBe('group');
    expect(g.getMemberRole(grp.id, owner.id)).toBe('owner');
    expect(g.memberCount(grp.id)).toBe(1);
    expect(g.listMyGroups(owner.id).map((x) => x.id)).toContain(grp.id);
  });
  it('建群标题为空 400；慢速模式负数 400；初始成员不存在 404', () => {
    const owner = mkUser('grp2');
    expect(codeOf(() => g.createGroup(owner.id, { title: '  ' }))).toBe('INVALID_TITLE');
    expect(codeOf(() => g.createGroup(owner.id, { title: 'A', slow_mode_seconds: -5 }))).toBe('INVALID_SLOW_MODE');
    expect(codeOf(() => g.createGroup(owner.id, { title: 'A', member_ids: ['no-such-user'] }))).toBe('MEMBER_NOT_FOUND');
  });
  it('建群时带初始成员：成员为 member 角色，也是会话成员', () => {
    const owner = mkUser('grp3');
    const m1 = mkUser('grp4');
    const grp = g.createGroup(owner.id, { title: '带人建群', member_ids: [m1.id] });
    expect(g.memberCount(grp.id)).toBe(2);
    expect(g.getMemberRole(grp.id, m1.id)).toBe('member');
    expect(chat.isMember(grp.conversation_id, m1.id)).toBe(true);
  });
});

describe('200 人上限（复用 rules.ts canAddGroupMember）', () => {
  it('纯函数：199+1 通过，200+1 失败，错误码 GROUP_FULL', () => {
    expect(canAddGroupMember(199, 1).ok).toBe(true);
    expect(canAddGroupMember(200, 1).ok).toBe(false);
    const r = canAddGroupMember(200, 1);
    if (!r.ok) expect(r.code).toBe('GROUP_FULL');
    expect(GROUP_MAX_MEMBERS).toBe(200);
  });
  it('实测：加到 200 人后第 201 人 409 GROUP_FULL', () => {
    const owner = mkUser('cap1');
    const grp = g.createGroup(owner.id, { title: '满员群' });
    for (let i = 0; i < 199; i++) {
      const uid = mkUserRowFast();
      const r = g.addMember(grp.id, owner.id, uid);
      expect(r.added).toBe(true);
    }
    expect(g.memberCount(grp.id)).toBe(200);
    const extra = mkUserRowFast();
    expect(codeOf(() => g.addMember(grp.id, owner.id, extra))).toBe('GROUP_FULL');
    expect(statusOf(() => g.addMember(grp.id, owner.id, extra))).toBe(409);
    expect(g.memberCount(grp.id)).toBe(200);
  });
  it('重复加人幂等（deduped），不占名额', () => {
    const owner = mkUser('cap2');
    const m = mkUser('cap3');
    const grp = g.createGroup(owner.id, { title: '去重群' });
    expect(g.addMember(grp.id, owner.id, m.id).added).toBe(true);
    const r = g.addMember(grp.id, owner.id, m.id);
    expect(r.deduped).toBe(true);
    expect(g.memberCount(grp.id)).toBe(2);
  });
});

describe('成员增删与权限', () => {
  it('非管理员删成员 403 NOT_GROUP_ADMIN；管理员可删；不可删群主', () => {
    const owner = mkUser('mem1');
    const member = mkUser('mem2');
    const victim = mkUser('mem3');
    const grp = g.createGroup(owner.id, { title: '删人群', member_ids: [member.id, victim.id] });
    expect(codeOf(() => g.removeMember(grp.id, member.id, victim.id))).toBe('NOT_GROUP_ADMIN');
    expect(statusOf(() => g.removeMember(grp.id, member.id, victim.id))).toBe(403);
    expect(g.memberCount(grp.id)).toBe(3);
    const r = g.removeMember(grp.id, owner.id, victim.id);
    expect(r.removed).toBe(true);
    expect(g.memberCount(grp.id)).toBe(2);
    expect(chat.isMember(grp.conversation_id, victim.id)).toBe(false);
    expect(codeOf(() => g.removeMember(grp.id, owner.id, owner.id))).toBe('OWNER_CANNOT_LEAVE');
    expect(codeOf(() => g.removeMember(grp.id, member.id, owner.id))).toBe('NOT_GROUP_ADMIN');
  });
  it('非管理员加人 403；普通成员可自己退群', () => {
    const owner = mkUser('mem4');
    const member = mkUser('mem5');
    const outsider = mkUser('mem6');
    const grp = g.createGroup(owner.id, { title: '加人群', member_ids: [member.id] });
    expect(codeOf(() => g.addMember(grp.id, member.id, outsider.id))).toBe('NOT_GROUP_ADMIN');
    const r = g.removeMember(grp.id, member.id, member.id);
    expect(r.removed).toBe(true);
    expect(g.memberCount(grp.id)).toBe(1);
  });
  it('非成员读群详情应被挡（serializeGroup is_member=false，invite 不可见）', () => {
    const owner = mkUser('mem7');
    const stranger = mkUser('mem8');
    const grp = g.createGroup(owner.id, { title: '私人群' });
    g.rotateInviteCode(grp.id, owner.id);
    const fresh = g.getGroup(grp.id)!;
    const view = g.serializeGroup(fresh, stranger.id);
    expect(view.is_member).toBe(false);
    expect(view.invite_code).toBeNull();
    expect(view.invite_link).toBeNull();
    expect(g.serializeGroup(fresh, owner.id).invite_code).not.toBeNull();
  });
});

describe('角色升级 / 降级', () => {
  it('群主可升 member→admin、降 admin→member；角色同步到 conversation_members', () => {
    const owner = mkUser('role1');
    const m = mkUser('role2');
    const grp = g.createGroup(owner.id, { title: '角色群', member_ids: [m.id] });
    expect(g.setRole(grp.id, owner.id, m.id, 'admin').role).toBe('admin');
    expect(g.getMemberRole(grp.id, m.id)).toBe('admin');
    const cm = dbMod.getDb().prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(
      grp.conversation_id, m.id,
    ) as { role: string };
    expect(cm.role).toBe('admin');
    expect(g.setRole(grp.id, owner.id, m.id, 'member').role).toBe('member');
    expect(g.getMemberRole(grp.id, m.id)).toBe('member');
  });
  it('非群主改角色 403；群主角色不可改；非法角色 400', () => {
    const owner = mkUser('role3');
    const admin = mkUser('role4');
    const member = mkUser('role5');
    const grp = g.createGroup(owner.id, { title: '角色群2', member_ids: [admin.id, member.id] });
    g.setRole(grp.id, owner.id, admin.id, 'admin');
    expect(codeOf(() => g.setRole(grp.id, admin.id, member.id, 'admin'))).toBe('NOT_GROUP_OWNER');
    expect(statusOf(() => g.setRole(grp.id, admin.id, member.id, 'admin'))).toBe(403);
    expect(codeOf(() => g.setRole(grp.id, owner.id, owner.id, 'admin'))).toBe('CANNOT_CHANGE_SELF');
    expect(codeOf(() => g.setRole(grp.id, owner.id, member.id, 'owner'))).toBe('INVALID_ROLE');
    expect(codeOf(() => g.setRole(grp.id, owner.id, 'no-such-user', 'admin'))).toBe('NOT_MEMBER');
  });
});

describe('邀请码入群', () => {
  it('生成邀请码 → 凭码入群 201；重复入群 deduped；错码 404 INVALID_INVITE', () => {
    const owner = mkUser('inv1');
    const joiner = mkUser('inv2');
    const grp = g.createGroup(owner.id, { title: '邀请群' });
    const { invite_code, invite_link } = g.rotateInviteCode(grp.id, owner.id);
    expect(invite_code.startsWith('g-')).toBe(true);
    expect(invite_link).toContain(`code=${invite_code}`);
    const r = g.joinByInviteCode(invite_code, joiner.id);
    expect(r.joined).toBe(true);
    expect(r.member_count).toBe(2);
    expect(g.isGroupMember(grp.id, joiner.id)).toBe(true);
    expect(g.joinByInviteCode(invite_code, joiner.id).deduped).toBe(true);
    expect(codeOf(() => g.joinByInviteCode('g-不存在的码', joiner.id))).toBe('INVALID_INVITE');
    expect(statusOf(() => g.joinByInviteCode('g-不存在的码', joiner.id))).toBe(404);
  });
  it('轮换邀请码后旧码失效，新码可用', () => {
    const owner = mkUser('inv3');
    const joiner = mkUser('inv4');
    const grp = g.createGroup(owner.id, { title: '轮换群' });
    const first = g.rotateInviteCode(grp.id, owner.id);
    const second = g.rotateInviteCode(grp.id, owner.id);
    expect(second.invite_code).not.toBe(first.invite_code);
    expect(codeOf(() => g.joinByInviteCode(first.invite_code, joiner.id))).toBe('INVALID_INVITE');
    expect(g.joinByInviteCode(second.invite_code, joiner.id).joined).toBe(true);
  });
  it('非管理员不可生成邀请码 403；满员群凭码入群 409 GROUP_FULL', () => {
    const owner = mkUser('inv5');
    const member = mkUser('inv6');
    const grp = g.createGroup(owner.id, { title: '满员邀请群', member_ids: [member.id] });
    expect(codeOf(() => g.rotateInviteCode(grp.id, member.id))).toBe('NOT_GROUP_ADMIN');
    // 填满到 200 人
    for (let i = 0; i < 198; i++) g.addMember(grp.id, owner.id, mkUserRowFast());
    expect(g.memberCount(grp.id)).toBe(200);
    const { invite_code } = g.rotateInviteCode(grp.id, owner.id);
    const outsider = mkUserRowFast();
    expect(codeOf(() => g.joinByInviteCode(invite_code, outsider))).toBe('GROUP_FULL');
    expect(statusOf(() => g.joinByInviteCode(invite_code, outsider))).toBe(409);
  });
});

describe('慢速模式占位 / 入群审批队列', () => {
  it('慢速模式只保存不执行：建群 30s → 改 60s，序列化 slow_mode_enforced=false', () => {
    const owner = mkUser('ph1');
    const grp = g.createGroup(owner.id, { title: '慢速群', slow_mode_seconds: 30 });
    expect(grp.slow_mode_seconds).toBe(30);
    const updated = g.updateGroup(grp.id, owner.id, { slow_mode_seconds: 60 });
    expect(updated.slow_mode_seconds).toBe(60);
    expect(g.serializeGroup(updated, owner.id).slow_mode_enforced).toBe(false);
  });
  it('入群审批：开启后凭码加入返回 pending_approval，落 pending 申请；关闭后可入群', () => {
    const owner = mkUser('ph2');
    const joiner = mkUser('ph3');
    const grp = g.createGroup(owner.id, { title: '审批群', join_approval: true });
    expect(grp.join_approval).toBe(1);
    const { invite_code } = g.rotateInviteCode(grp.id, owner.id);
    const r = g.joinByInviteCode(invite_code, joiner.id);
    expect(r.pending_approval).toBe(true);
    expect(r.joined).toBe(false);
    expect(g.isGroupMember(grp.id, joiner.id)).toBe(false);
    expect(g.memberCount(grp.id)).toBe(1);
    // 审批队列：已落一条 pending 申请，管理员可见
    expect(g.listJoinRequests(grp.id, owner.id).length).toBe(1);
    expect(g.listJoinRequests(grp.id, owner.id)[0].status).toBe('pending');
    expect(g.serializeGroup(g.getGroup(grp.id)!, owner.id).pending_join_requests).toBe(1);
    // 普通成员（非管理员）看不到审批队列
    const plain = mkUser('ph3b');
    g.addMember(grp.id, owner.id, plain.id);
    expect(codeOf(() => g.listJoinRequests(grp.id, plain.id))).toBe('NOT_GROUP_ADMIN');
    expect(statusOf(() => g.listJoinRequests(grp.id, plain.id))).toBe(403);
    // 关闭审批后同一邀请码可入群，旧 pending 申请随之解决
    g.updateGroup(grp.id, owner.id, { join_approval: false });
    expect(g.joinByInviteCode(invite_code, joiner.id).joined).toBe(true);
    expect(g.listJoinRequests(grp.id, owner.id)[0].status).toBe('approved');
  });
});

describe('群消息与回执（复用现有消息路由语义）', () => {
  it('群消息先入库：一人发消息，其余成员各得一条 delivered 回执', () => {
    const owner = mkUser('rcpt1');
    const m1 = mkUser('rcpt2');
    const m2 = mkUser('rcpt3');
    const grp = g.createGroup(owner.id, { title: '回执群', member_ids: [m1.id, m2.id] });
    const { message } = chat.sendMessage({
      conversationId: grp.conversation_id, senderId: owner.id, clientMessageId: 'grp-rcpt-1', type: 'text', body: '大家好',
    });
    const summary = g.groupReceiptSummary(message.id);
    expect(summary.total_members).toBe(3);
    expect(summary.delivered).toBe(2);
    expect(summary.read).toBe(0);
    // 一人已读后 read=1，delivered 仍为 2（delivered 含已读）
    dbMod.getDb().prepare(`UPDATE message_receipts SET status = 'read', read_at = ? WHERE message_id = ? AND user_id = ?`).run(
      new Date().toISOString(), message.id, m1.id,
    );
    const s2 = g.groupReceiptSummary(message.id);
    expect(s2.delivered).toBe(2);
    expect(s2.read).toBe(1);
  });
  it('解散群组仅群主可操作；解散后群与会话一并删除', () => {
    const owner = mkUser('del1');
    const m = mkUser('del2');
    const grp = g.createGroup(owner.id, { title: '解散群', member_ids: [m.id] });
    expect(codeOf(() => g.deleteGroup(grp.id, m.id))).toBe('NOT_GROUP_OWNER');
    g.deleteGroup(grp.id, owner.id);
    expect(g.getGroup(grp.id)).toBeUndefined();
    expect(dbMod.getDb().prepare('SELECT 1 FROM conversations WHERE id = ?').get(grp.conversation_id)).toBeUndefined();
  });
});

describe('迁移幂等', () => {
  it('applyGroupsMigration 可重复执行；groups / group_roles 表存在', () => {
    const d = dbMod.getDb();
    g.applyGroupsMigration(d);
    g.applyGroupsMigration(d);
    const tables = new Set(
      (d.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name),
    );
    expect(tables.has('groups')).toBe(true);
    expect(tables.has('group_roles')).toBe(true);
    const cols = (d.prepare('PRAGMA table_info(groups)').all() as { name: string }[]).map((c) => c.name);
    for (const col of ['id', 'conversation_id', 'slow_mode_seconds', 'join_approval', 'description', 'created_at']) {
      expect(cols).toContain(col);
    }
    const rcols = (d.prepare('PRAGMA table_info(group_roles)').all() as { name: string }[]).map((c) => c.name);
    for (const col of ['group_id', 'user_id', 'role', 'granted_by', 'granted_at']) expect(rcols).toContain(col);
  });
});

describe('管理员删消息（2026-11-13 fix）', () => {
  let setupSeq = 0;
  function setup() {
    setupSeq += 1;
    const owner = mkUser(`delmsg1_${setupSeq}`);
    const admin = mkUser(`delmsg2_${setupSeq}`);
    const member = mkUser(`delmsg3_${setupSeq}`);
    const grp = g.createGroup(owner.id, { title: '删消息群', member_ids: [admin.id, member.id] });
    g.setRole(grp.id, owner.id, admin.id, 'admin');
    return { owner, admin, member, grp };
  }
  function send(grp: ReturnType<typeof g.createGroup>, senderId: string, body: string) {
    return chat.sendMessage({
      conversationId: grp.conversation_id, senderId, clientMessageId: `delmsg-${Date.now()}-${Math.random()}`, type: 'text', body,
    }).message;
  }
  it('管理员可删群内任意成员的消息；消息行与回执一并消失', () => {
    const { owner, member, grp } = setup();
    const m = send(grp, member.id, '待删消息');
    const r = g.deleteGroupMessage(grp.id, owner.id, m.id);
    expect(r.deleted).toBe(true);
    const d = dbMod.getDb();
    expect(d.prepare('SELECT 1 FROM messages WHERE id = ?').get(m.id)).toBeUndefined();
    expect(d.prepare('SELECT 1 FROM message_receipts WHERE message_id = ?').get(m.id)).toBeUndefined();
  });
  it('管理员删自己的消息、删最后一条消息时会话快照重建为上一条', () => {
    const { admin, member, grp } = setup();
    const first = send(grp, member.id, '第一条');
    const last = send(grp, admin.id, '最后一条');
    const d = dbMod.getDb();
    expect((d.prepare('SELECT last_message_id FROM conversations WHERE id = ?').get(grp.conversation_id) as { last_message_id: string }).last_message_id).toBe(last.id);
    g.deleteGroupMessage(grp.id, admin.id, last.id);
    const conv = d.prepare('SELECT last_message_id, last_message_preview FROM conversations WHERE id = ?').get(grp.conversation_id) as { last_message_id: string; last_message_preview: string };
    expect(conv.last_message_id).toBe(first.id);
    expect(conv.last_message_preview).toBe('第一条');
  });
  it('删唯一一条消息后会话快照清空；普通成员删他人消息 403；删不存在消息 404；跨群消息 404', () => {
    const { owner, member, grp } = setup();
    const only = send(grp, member.id, '唯一一条');
    expect(codeOf(() => g.deleteGroupMessage(grp.id, member.id, only.id))).toBe('NOT_GROUP_ADMIN');
    expect(statusOf(() => g.deleteGroupMessage(grp.id, member.id, only.id))).toBe(403);
    expect(codeOf(() => g.deleteGroupMessage(grp.id, owner.id, 'no-such-message'))).toBe('NOT_FOUND');
    const other = g.createGroup(owner.id, { title: '另一群' });
    const otherMsg = send(other, owner.id, '别群消息');
    expect(codeOf(() => g.deleteGroupMessage(grp.id, owner.id, otherMsg.id))).toBe('NOT_FOUND');
    g.deleteGroupMessage(grp.id, owner.id, only.id);
    const d = dbMod.getDb();
    const conv = d.prepare('SELECT last_message_id FROM conversations WHERE id = ?').get(grp.conversation_id) as { last_message_id: string | null };
    expect(conv.last_message_id).toBeNull();
  });
});

describe('管理员禁言（2026-11-13 fix）', () => {
  let setupSeq = 0;
  function setup() {
    setupSeq += 1;
    const owner = mkUser(`mute1_${setupSeq}`);
    const admin = mkUser(`mute2_${setupSeq}`);
    const member = mkUser(`mute3_${setupSeq}`);
    const grp = g.createGroup(owner.id, { title: '禁言群', member_ids: [admin.id, member.id] });
    g.setRole(grp.id, owner.id, admin.id, 'admin');
    return { owner, admin, member, grp };
  }
  it('管理员禁言成员后 assertNotGroupMuted 抛 403 GROUP_MUTED；解禁后恢复', () => {
    const { owner, member, grp } = setup();
    expect(g.isGroupMuted(grp.id, member.id).muted).toBe(false);
    const r = g.muteMember(grp.id, owner.id, member.id);
    expect(r.muted).toBe(true);
    expect(r.muted_until).toBeNull();
    expect(g.isGroupMuted(grp.id, member.id).muted).toBe(true);
    expect(codeOf(() => g.assertNotGroupMuted(grp.conversation_id, member.id))).toBe('GROUP_MUTED');
    expect(statusOf(() => g.assertNotGroupMuted(grp.conversation_id, member.id))).toBe(403);
    expect(g.listMutes(grp.id, owner.id).length).toBe(1);
    expect(g.listMutes(grp.id, owner.id)[0].user_id).toBe(member.id);
    const u = g.unmuteMember(grp.id, owner.id, member.id);
    expect(u.muted).toBe(false);
    expect(g.isGroupMuted(grp.id, member.id).muted).toBe(false);
    expect(() => g.assertNotGroupMuted(grp.conversation_id, member.id)).not.toThrow();
    expect(g.listMutes(grp.id, owner.id).length).toBe(0);
  });
  it('禁言带时长：muted_until 落库；过期禁言视为未禁言；非群会话不受影响', () => {
    const { owner, member, grp } = setup();
    const r = g.muteMember(grp.id, owner.id, member.id, 3600);
    expect(r.muted_until).not.toBeNull();
    expect(new Date(r.muted_until!).getTime()).toBeGreaterThan(Date.now());
    // 直接写一条已过期的禁言行，isGroupMuted 应判未禁言
    const d = dbMod.getDb();
    g.unmuteMember(grp.id, owner.id, member.id);
    const past = new Date(Date.now() - 1000).toISOString();
    d.prepare(`INSERT INTO group_mutes (id, group_id, user_id, muted_by, muted_at, muted_until) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(`mute-exp-${Date.now()}`, grp.id, member.id, owner.id, past, past);
    expect(g.isGroupMuted(grp.id, member.id).muted).toBe(false);
    expect(() => g.assertNotGroupMuted(grp.conversation_id, member.id)).not.toThrow();
    // 非群会话（1v1）不受禁言影响：无 group 行即放行
    expect(() => g.assertNotGroupMuted('no-such-conversation', member.id)).not.toThrow();
  });
  it('权限：普通成员禁言 403；管理员禁言管理员须群主 403；禁言群主/自己 403；禁言非成员 404；非法时长 400', () => {
    const { owner, admin, member, grp } = setup();
    const other = mkUser(`mute4_${setupSeq}`);
    expect(codeOf(() => g.muteMember(grp.id, member.id, admin.id))).toBe('NOT_GROUP_ADMIN');
    expect(codeOf(() => g.muteMember(grp.id, admin.id, admin.id))).toBe('CANNOT_MUTE_SELF');
    expect(codeOf(() => g.muteMember(grp.id, admin.id, owner.id))).toBe('CANNOT_MUTE_OWNER');
    expect(codeOf(() => g.muteMember(grp.id, admin.id, member.id))).toBeNull(); // 管理员可禁言普通成员
    g.unmuteMember(grp.id, owner.id, member.id);
    expect(codeOf(() => g.muteMember(grp.id, owner.id, admin.id))).toBeNull(); // 群主可禁言管理员
    g.unmuteMember(grp.id, owner.id, admin.id);
    expect(codeOf(() => g.muteMember(grp.id, owner.id, other.id))).toBe('NOT_MEMBER');
    expect(codeOf(() => g.muteMember(grp.id, owner.id, member.id, 0))).toBe('INVALID_DURATION');
    expect(codeOf(() => g.muteMember(grp.id, owner.id, member.id, -5))).toBe('INVALID_DURATION');
    expect(codeOf(() => g.listMutes(grp.id, member.id))).toBe('NOT_GROUP_ADMIN');
  });
});

describe('入群审批通过 / 驳回（2026-11-13 fix）', () => {
  it('管理员批准：申请人入群；驳回：不入群；重复处理 409；非管理员 403', () => {
    const owner = mkUser('appr1');
    const admin = mkUser('appr2');
    const joiner = mkUser('appr3');
    const rejected = mkUser('appr4');
    const grp = g.createGroup(owner.id, { title: '审批通过群', join_approval: true, member_ids: [admin.id] });
    g.setRole(grp.id, owner.id, admin.id, 'admin');
    const { invite_code } = g.rotateInviteCode(grp.id, owner.id);
    expect(g.joinByInviteCode(invite_code, joiner.id).pending_approval).toBe(true);
    expect(g.joinByInviteCode(invite_code, rejected.id).pending_approval).toBe(true);
    // 重复申请不产生第二条 pending
    expect(g.joinByInviteCode(invite_code, joiner.id).pending_approval).toBe(true);
    expect(g.listJoinRequests(grp.id, owner.id).length).toBe(2);
    const reqs = g.listJoinRequests(grp.id, owner.id);
    const jReq = reqs.find((r) => r.user_id === joiner.id)!;
    const rReq = reqs.find((r) => r.user_id === rejected.id)!;
    // 普通成员不可审批
    const plain = mkUser('appr5');
    g.addMember(grp.id, owner.id, plain.id);
    expect(codeOf(() => g.decideJoinRequest(grp.id, plain.id, jReq.id, 'approve'))).toBe('NOT_GROUP_ADMIN');
    // 管理员批准 joiner
    const ok = g.decideJoinRequest(grp.id, admin.id, jReq.id, 'approve');
    expect(ok.status).toBe('approved');
    expect(g.isGroupMember(grp.id, joiner.id)).toBe(true);
    expect(ok.member_count).toBe(4);
    // 驳回 rejected
    const no = g.decideJoinRequest(grp.id, owner.id, rReq.id, 'reject');
    expect(no.status).toBe('rejected');
    expect(g.isGroupMember(grp.id, rejected.id)).toBe(false);
    // 重复处理 409
    expect(codeOf(() => g.decideJoinRequest(grp.id, owner.id, jReq.id, 'approve'))).toBe('ALREADY_DECIDED');
    expect(statusOf(() => g.decideJoinRequest(grp.id, owner.id, jReq.id, 'approve'))).toBe(409);
    expect(codeOf(() => g.decideJoinRequest(grp.id, owner.id, 'no-such-req', 'approve'))).toBe('NOT_FOUND');
  });
});

describe('迁移幂等（新增表）', () => {
  it('group_mutes / group_join_requests 表与 pending 唯一索引存在', () => {
    const d = dbMod.getDb();
    g.applyGroupsMigration(d);
    const tables = new Set(
      (d.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name),
    );
    expect(tables.has('group_mutes')).toBe(true);
    expect(tables.has('group_join_requests')).toBe(true);
    const idx = (d.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'group_join_requests'`).all() as { name: string }[]).map((r) => r.name);
    expect(idx).toContain('group_join_requests_pending_idx');
  });
});
