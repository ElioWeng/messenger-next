import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uuidv7 } from '../src/lib/ids';
import type { ApiError } from '../src/lib/channels';

// Temp DB for the whole file (set before importing db modules).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-test-1b-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.OUTBOX_DIR = path.join(tmpDir, 'outbox');

let users: typeof import('../src/lib/users');
let chat: typeof import('../src/lib/chat');
let dbMod: typeof import('../src/lib/db');
let ch: typeof import('../src/lib/channels');
let folders: typeof import('../src/lib/folders');

beforeAll(async () => {
  users = await import('../src/lib/users');
  chat = await import('../src/lib/chat');
  dbMod = await import('../src/lib/db');
  ch = await import('../src/lib/channels');
  folders = await import('../src/lib/folders');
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

describe('@用户名规则', () => {
  it('合法名通过：3–32 位、字母开头、仅 [a-z0-9_]', () => {
    expect(ch.validatePublicUsername('alice_1').ok).toBe(true);
    expect(ch.validatePublicUsername('ab').ok).toBe(false);
    expect(ch.validatePublicUsername('1abc').ok).toBe(false);
    expect(ch.validatePublicUsername('a'.repeat(33)).ok).toBe(false);
  });
  it('点号不被接受（比注册校验更严）', () => {
    const r = ch.validatePublicUsername('alice.demo');
    expect(r.ok).toBe(false);
  });
  it('保留名禁止：admin / support / telegram / messenger', () => {
    for (const n of ['admin', 'support', 'telegram', 'messenger']) {
      const r = ch.validatePublicUsername(n);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('USERNAME_RESERVED');
    }
  });
  it('改名 30 天冷却：第二次改名 409 USERNAME_COOLDOWN（不是 429）', () => {
    const u = mkUser('uname1');
    const first = ch.changeUsername(u.id, 'uname1_new');
    expect(first.username).toBe('uname1_new');
    const err = codeOf(() => ch.changeUsername(u.id, 'uname1_new2'));
    expect(err).toBe('USERNAME_COOLDOWN');
    // 冷却状态码确为 409
    try {
      ch.changeUsername(u.id, 'uname1_new2');
      expect.unreachable();
    } catch (e) {
      expect((e as ApiError).status).toBe(409);
    }
  });
  it('改名重名 409；改回同名不消耗冷却', () => {
    const a = mkUser('uname2');
    const b = mkUser('uname3');
    ch.changeUsername(a.id, 'shared_name');
    expect(codeOf(() => ch.changeUsername(b.id, 'shared_name'))).toBe('USERNAME_EXISTS');
    expect(ch.changeUsername(a.id, 'shared_name').username).toBe('shared_name');
  });
  it('用户名与频道名共享命名空间', () => {
    const owner = mkUser('uname4');
    ch.createChannel(owner.id, { title: 'T', username: 'taken_by_channel' });
    const u = mkUser('uname5');
    expect(codeOf(() => ch.changeUsername(u.id, 'taken_by_channel'))).toBe('USERNAME_EXISTS');
  });
});

describe('频道：创建 / 订阅 / 发帖权限', () => {
  it('创建频道：会话 kind=channel，创建者为 owner 成员', () => {
    const owner = mkUser('chan1');
    const c = ch.createChannel(owner.id, { title: '公告', description: 'd', username: 'chan_news' });
    expect(c.title).toBe('公告');
    expect(c.subscriber_count).toBe(0);
    const conv = dbMod.getDb().prepare('SELECT type, kind FROM conversations WHERE id = ?').get(c.conversation_id) as {
      type: string; kind: string;
    };
    expect(conv.type).toBe('channel');
    expect(conv.kind).toBe('channel');
    const m = dbMod.getDb().prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(
      c.conversation_id, owner.id,
    ) as { role: string };
    expect(m.role).toBe('owner');
  });
  it('频道用户名重复 409；标题为空 400', () => {
    const owner = mkUser('chan2');
    ch.createChannel(owner.id, { title: 'A', username: 'chan_dup' });
    expect(codeOf(() => ch.createChannel(owner.id, { title: 'B', username: 'chan_dup' }))).toBe('USERNAME_EXISTS');
    expect(codeOf(() => ch.createChannel(owner.id, { title: '  ' }))).toBe('INVALID_TITLE');
  });
  it('订阅 / 重复订阅幂等 / 取消订阅 / 订阅数缓存同步', () => {
    const owner = mkUser('chan3');
    const sub = mkUser('chan4');
    const c = ch.createChannel(owner.id, { title: 'C' });
    const r1 = ch.subscribeChannel(c.id, sub.id);
    expect(r1.subscribed).toBe(true);
    expect(r1.subscriber_count).toBe(1);
    const r2 = ch.subscribeChannel(c.id, sub.id);
    expect(r2.deduped).toBe(true);
    expect(r2.subscriber_count).toBe(1);
    const r3 = ch.unsubscribeChannel(c.id, sub.id);
    expect(r3.was_subscribed).toBe(true);
    expect(r3.subscriber_count).toBe(0);
    expect(ch.getChannel(c.id)!.subscriber_count).toBe(0);
  });
  it('频道主订阅自己 409；私密频道不可直接订阅 403', () => {
    const owner = mkUser('chan5');
    const pub = ch.createChannel(owner.id, { title: 'P' });
    expect(codeOf(() => ch.subscribeChannel(pub.id, owner.id))).toBe('CHANNEL_OWNER');
    const priv = ch.createChannel(owner.id, { title: 'Q', is_public: false });
    const other = mkUser('chan6');
    try {
      ch.subscribeChannel(priv.id, other.id);
      expect.unreachable();
    } catch (e) {
      expect((e as ApiError).code).toBe('NOT_PUBLIC');
      expect((e as ApiError).status).toBe(403);
    }
  });
  it('仅管理员可发帖：订阅者与路人均 403；发帖署频道名', () => {
    const owner = mkUser('chan7');
    const sub = mkUser('chan8');
    const c = ch.createChannel(owner.id, { title: '发帖频道' });
    ch.subscribeChannel(c.id, sub.id);
    expect(codeOf(() => ch.postToChannel(c.id, sub.id, { body: 'hi' }))).toBe('NOT_CHANNEL_ADMIN');
    const { message } = ch.postToChannel(c.id, owner.id, { body: '第一条公告' });
    expect(message.body).toBe('第一条公告');
    const post = ch.serializeChannelPost(message, sub.id, c.title);
    expect(post.channel_name).toBe('发帖频道');
    expect(post.sender_id).toBe(owner.id);
  });
  it('解散频道仅主可操作；解散后订阅与会话一并删除', () => {
    const owner = mkUser('chan9');
    const sub = mkUser('chan10');
    const c = ch.createChannel(owner.id, { title: '解散' });
    ch.subscribeChannel(c.id, sub.id);
    expect(codeOf(() => ch.deleteChannel(c.id, sub.id))).toBe('FORBIDDEN');
    ch.deleteChannel(c.id, owner.id);
    expect(ch.getChannel(c.id)).toBeUndefined();
    expect(dbMod.getDb().prepare('SELECT 1 FROM conversations WHERE id = ?').get(c.conversation_id)).toBeUndefined();
  });
});

describe('频道浏览计数（用户 + 24 小时去重）', () => {
  it('同一用户 24 小时内重复浏览只计 1 次；第二人 +1；作者不计；超 24 小时再计', () => {
    const owner = mkUser('view1');
    const s1 = mkUser('view2');
    const s2 = mkUser('view3');
    const c = ch.createChannel(owner.id, { title: '浏览' });
    ch.subscribeChannel(c.id, s1.id);
    ch.subscribeChannel(c.id, s2.id);
    const { message } = ch.postToChannel(c.id, owner.id, { body: '看我' });
    const v1 = ch.recordChannelView(message.id, s1.id);
    expect(v1).toEqual({ counted: true, view_count: 1 });
    expect(ch.recordChannelView(message.id, s1.id)).toEqual({ counted: false, view_count: 1 });
    expect(ch.recordChannelView(message.id, s2.id)).toEqual({ counted: true, view_count: 2 });
    expect(ch.recordChannelView(message.id, owner.id)).toEqual({ counted: false, view_count: 2 });
    // 回拨 25 小时：再次浏览重新计数
    dbMod.getDb().prepare(`UPDATE channel_post_views SET viewed_at = datetime('now', '-25 hours') WHERE message_id = ? AND user_id = ?`).run(message.id, s1.id);
    expect(ch.recordChannelView(message.id, s1.id)).toEqual({ counted: true, view_count: 3 });
  });
  it('非频道消息不计浏览', () => {
    const a = mkUser('view4');
    const b = mkUser('view5');
    const conv = users.getOrCreateDirect(a.id, b.id);
    const { message } = chat.sendMessage({ conversationId: conv, senderId: a.id, clientMessageId: 'v-1', type: 'text', body: 'hi' });
    expect(codeOf(() => ch.recordChannelView(message.id, b.id))).toBe('NOT_CHANNEL_POST');
  });
});

describe('文件夹 CRUD', () => {
  it('创建 / 列表 / 成员 PUT 替换 / 删除后解绑', () => {
    const a = mkUser('fold1');
    const b = mkUser('fold2');
    const conv = users.getOrCreateDirect(a.id, b.id);
    const f = folders.createFolder(a.id, { name: '工作' });
    expect(f.name).toBe('工作');
    expect(folders.listFolders(a.id).map((x) => x.name)).toContain('工作');
    const ids = folders.setFolderMembers(a.id, f.id, [conv]);
    expect(ids).toEqual([conv]);
    expect(folders.listFolders(a.id)[0].conversation_ids).toEqual([conv]);
    // 成员清空
    expect(folders.setFolderMembers(a.id, f.id, [])).toEqual([]);
    folders.deleteFolder(a.id, f.id);
    expect(folders.listFolders(a.id)).toEqual([]);
  });
  it('文件夹上限 10 个；他人文件夹不可改', () => {
    const a = mkUser('fold3');
    const b = mkUser('fold4');
    for (let i = 0; i < 10; i++) folders.createFolder(a.id, { name: `F${i}` });
    expect(codeOf(() => folders.createFolder(a.id, { name: 'F10' }))).toBe('FOLDER_LIMIT');
    const mine = folders.listFolders(a.id)[0];
    expect(codeOf(() => folders.setFolderMembers(b.id, mine.id, []))).toBe('FORBIDDEN');
    expect(codeOf(() => folders.deleteFolder(b.id, mine.id))).toBe('FORBIDDEN');
  });
  it('非自己会话不可加入文件夹', () => {
    const a = mkUser('fold5');
    const b = mkUser('fold6');
    const c = mkUser('fold7');
    const other = users.getOrCreateDirect(b.id, c.id);
    const f = folders.createFolder(a.id, { name: 'X' });
    expect(codeOf(() => folders.setFolderMembers(a.id, f.id, [other]))).toBe('CONVERSATION_NOT_FOUND');
  });
});

describe('置顶上限 5 / 静音 / 归档', () => {
  it('置顶 5 个后第 6 个 409 PIN_LIMIT；取消一个后可再顶', () => {
    const a = mkUser('pin1');
    const convs: string[] = [];
    for (let i = 0; i < 6; i++) {
      const peer = mkUser(`pinpeer${i}`);
      convs.push(users.getOrCreateDirect(a.id, peer.id));
    }
    for (let i = 0; i < 5; i++) expect(ch.togglePin(convs[i], a.id).is_pinned).toBe(true);
    expect(ch.countPinnedChats(a.id)).toBe(5);
    expect(codeOf(() => ch.togglePin(convs[5], a.id))).toBe('PIN_LIMIT');
    expect(ch.togglePin(convs[0], a.id).is_pinned).toBe(false);
    expect(ch.togglePin(convs[5], a.id).is_pinned).toBe(true);
  });
  it('静音与归档可反复切换；非成员 403', () => {
    const a = mkUser('mute1');
    const b = mkUser('mute2');
    const c = mkUser('mute3');
    const conv = users.getOrCreateDirect(a.id, b.id);
    expect(ch.toggleMute(conv, a.id).is_muted).toBe(true);
    expect(ch.toggleMute(conv, a.id).is_muted).toBe(false);
    const arch = ch.toggleArchive(conv, a.id);
    expect(arch.is_archived).toBe(true);
    expect(typeof arch.archived_at).toBe('string');
    expect(ch.toggleArchive(conv, a.id).is_archived).toBe(false);
    expect(codeOf(() => ch.toggleMute(conv, c.id))).toBe('NOT_MEMBER');
    expect(codeOf(() => ch.toggleArchive(conv, c.id))).toBe('NOT_MEMBER');
  });
});

describe('Saved Messages', () => {
  it('get-or-create 幂等；type/kind=saved；仅自己是成员', () => {
    const a = mkUser('saved1');
    const first = ch.getOrCreateSavedMessages(a.id);
    const second = ch.getOrCreateSavedMessages(a.id);
    expect(first.conversation_id).toBe(second.conversation_id);
    const conv = dbMod.getDb().prepare('SELECT type, kind FROM conversations WHERE id = ?').get(first.conversation_id) as {
      type: string; kind: string;
    };
    expect(conv.type).toBe('saved');
    expect(conv.kind).toBe('saved');
    const members = dbMod.getDb().prepare('SELECT count(*) AS n FROM conversation_members WHERE conversation_id = ?').get(
      first.conversation_id,
    ) as { n: number };
    expect(members.n).toBe(1);
    // 收藏的消息可被原会话成员转发进来（sendMessage 直写即代表转发落点）
    const { message } = chat.sendMessage({
      conversationId: first.conversation_id, senderId: a.id, clientMessageId: 'saved-1', type: 'text', body: '收藏',
    });
    expect(message.conversation_id).toBe(first.conversation_id);
  });
});

describe('L1 / D8：撤回清除已编辑、举报快照不泄漏占位', () => {
  it('撤回时触发器清除 is_edited；序列化也不再显示已编辑', () => {
    const a = mkUser('recall1');
    const b = mkUser('recall2');
    const conv = users.getOrCreateDirect(a.id, b.id);
    const { message } = chat.sendMessage({ conversationId: conv, senderId: a.id, clientMessageId: 'rc-1', type: 'text', body: '原消息' });
    // 模拟“先编辑后撤回”（E2E 截图复现的场景）
    dbMod.getDb().prepare(`UPDATE messages SET is_edited = 1, edited_at = ? WHERE id = ?`).run(new Date().toISOString(), message.id);
    dbMod.getDb().prepare(`UPDATE messages SET is_recalled = 1, recalled_at = ?, body = ? WHERE id = ?`).run(
      new Date().toISOString(), '{"recalled":true}', message.id,
    );
    const row = dbMod.getDb().prepare('SELECT is_edited, edited_at FROM messages WHERE id = ?').get(message.id) as {
      is_edited: number; edited_at: string | null;
    };
    expect(row.is_edited).toBe(0);
    expect(row.edited_at).toBeNull();
    const full = dbMod.getDb().prepare('SELECT * FROM messages WHERE id = ?').get(message.id) as Parameters<typeof chat.serializeMessage>[0];
    const s = chat.serializeMessage(full, b.id);
    expect(s.is_edited).toBe(false);
    expect(s.body).toBeNull();
  });
  it('举报快照触发器把占位 body 改写为“已撤回”；正常快照不动', () => {
    const d = dbMod.getDb();
    const reporter = mkUser('rep1');
    const snap = JSON.stringify({ message: { id: 'm1', body: '{"recalled":true}' } });
    d.prepare(
      `INSERT INTO reports (id, reporter_id, target_type, target_id, target_snapshot, reason, status, created_at, updated_at)
       VALUES (?, ?, 'message', 'm1', ?, 'spam', 'pending', ?, ?)`,
    ).run(uuidv7(), reporter.id, snap, new Date().toISOString(), new Date().toISOString());
    const stored = d.prepare('SELECT target_snapshot FROM reports WHERE target_id = ?').get('m1') as { target_snapshot: string };
    expect(stored.target_snapshot).not.toContain('recalled');
    expect(JSON.parse(stored.target_snapshot).message.body).toBe('已撤回');
    const normal = JSON.stringify({ message: { id: 'm2', body: 'hello' } });
    d.prepare(
      `INSERT INTO reports (id, reporter_id, target_type, target_id, target_snapshot, reason, status, created_at, updated_at)
       VALUES (?, ?, 'message', 'm2', ?, 'spam', 'pending', ?, ?)`,
    ).run(uuidv7(), reporter.id, normal, new Date().toISOString(), new Date().toISOString());
    const stored2 = d.prepare('SELECT target_snapshot FROM reports WHERE target_id = ?').get('m2') as { target_snapshot: string };
    expect(JSON.parse(stored2.target_snapshot).message.body).toBe('hello');
  });
  it('sanitizeReportSnapshot 纯函数：占位改写、其它原样、空值原样', () => {
    expect(chat.sanitizeReportSnapshot(JSON.stringify({ message: { body: '{"recalled":true}' } }))).toBe(
      JSON.stringify({ message: { body: '已撤回' } }),
    );
    const normal = JSON.stringify({ message: { body: 'hi' } });
    expect(chat.sanitizeReportSnapshot(normal)).toBe(normal);
    expect(chat.sanitizeReportSnapshot(null)).toBeNull();
  });
  it('reports target_type 新增 bot / sticker_pack 占位值可入库（审核链不变）', () => {
    const d = dbMod.getDb();
    const reporter = mkUser('rep2');
    for (const t of ['bot', 'sticker_pack']) {
      d.prepare(
        `INSERT INTO reports (id, reporter_id, target_type, target_id, reason, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'spam', 'pending', ?, ?)`,
      ).run(uuidv7(), reporter.id, t, 'x1', new Date().toISOString(), new Date().toISOString());
    }
    const n = d.prepare(`SELECT count(*) AS n FROM reports WHERE target_type IN ('bot','sticker_pack')`).get() as { n: number };
    expect(n.n).toBe(2);
  });
});

describe('迁移幂等', () => {
  it('applyPhase1BMigration 可重复执行；新表全部存在', () => {
    const d = dbMod.getDb();
    dbMod.applyPhase1BMigration(d);
    dbMod.applyPhase1BMigration(d);
    const tables = new Set(
      (d.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name),
    );
    for (const t of ['channels', 'channel_subscriptions', 'chat_folders', 'folder_members', 'channel_post_views']) {
      expect(tables.has(t)).toBe(true);
    }
    const cols = (d.prepare('PRAGMA table_info(conversation_members)').all() as { name: string }[]).map((c) => c.name);
    for (const col of ['pinned_at', 'is_archived', 'archived_at', 'folder_id']) expect(cols).toContain(col);
    expect((d.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map((c) => c.name)).toContain('view_count');
    expect((d.prepare('PRAGMA table_info(conversations)').all() as { name: string }[]).map((c) => c.name)).toContain('kind');
  });
});
