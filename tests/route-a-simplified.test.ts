// Route A 简化版核心流程测试（只覆盖简化版保留的 7 项 + P0 修复 + 小修）。
// 临时库：DB_PATH/UPLOADS_DIR/OUTBOX_DIR 指向 mkdtemp，不碰真实库。
// 需要登录的路由用 vi.mock('@/lib/http') 把 requireUser 换成可切换的
// 假用户；logout 路由直接调 cookies()，在 Vitest 里无法调用，
// 改测它依赖的 revokeSessionByAccess。
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import type { WebSocket as ServerWebSocket } from 'ws';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-routea-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.OUTBOX_DIR = path.join(tmpDir, 'outbox');
delete process.env.SEED_DEMO;

// Fake authenticated user for requireUser() (switched per test).
const authState = vi.hoisted(() => ({
  user: null as null | {
    id: string;
    public_id: string;
    email: string;
    username: string;
    status: string;
    display_name: string;
  },
}));
vi.mock('@/lib/http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/http')>();
  return {
    ...actual,
    requireUser: async () => {
      if (!authState.user) return actual.err('未登录', 401, 'UNAUTHORIZED');
      return authState.user;
    },
    currentUser: async () => authState.user,
  };
});

function postReq(url: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function getReq(url: string): NextRequest {
  return new NextRequest(`http://localhost${url}`);
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

let users: typeof import('../src/lib/users');
let chat: typeof import('../src/lib/chat');
let dbMod: typeof import('../src/lib/db');
let auth: typeof import('../src/lib/auth');
let realtime: typeof import('../src/lib/realtime');
let channelsLib: typeof import('../src/lib/channels');
let registerRoute: typeof import('../app/api/auth/register/route');
let loginRoute: typeof import('../app/api/auth/login/route');
let friendsRoute: typeof import('../app/api/friends/route');
let respondRoute: typeof import('../app/api/friends/requests/[id]/respond/route');
let messagesRoute: typeof import('../app/api/conversations/[id]/messages/route');
let readRoute: typeof import('../app/api/conversations/[id]/read/route');
let usersPatchRoute: typeof import('../app/api/users/[id]/route');
let searchRoute: typeof import('../app/api/users/search/route');
let proxyMod: typeof import('../proxy');
let seedMod: typeof import('../scripts/seed');

beforeAll(async () => {
  users = await import('../src/lib/users');
  chat = await import('../src/lib/chat');
  dbMod = await import('../src/lib/db');
  auth = await import('../src/lib/auth');
  realtime = await import('../src/lib/realtime');
  channelsLib = await import('../src/lib/channels');
  registerRoute = await import('../app/api/auth/register/route');
  loginRoute = await import('../app/api/auth/login/route');
  friendsRoute = await import('../app/api/friends/route');
  respondRoute = await import('../app/api/friends/requests/[id]/respond/route');
  messagesRoute = await import('../app/api/conversations/[id]/messages/route');
  readRoute = await import('../app/api/conversations/[id]/read/route');
  usersPatchRoute = await import('../app/api/users/[id]/route');
  searchRoute = await import('../app/api/users/search/route');
  proxyMod = await import('../proxy');
  seedMod = await import('../scripts/seed');
  dbMod.getDb();
});

afterAll(() => {
  try {
    dbMod.closeDb();
  } catch {
    /* ignore */
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function asUser(u: { id: string; public_id: string; email: string; username: string; display_name: string }) {
  authState.user = { ...u, status: 'active' };
}

function mkUser(email: string, username: string, displayName: string) {
  const r = users.createUser({ email, username, password: 'StrongPass123', displayName, verified: true });
  const row = users.findUserByEmail(email)!;
  return { id: String(row.id), public_id: r.public_id, email, username, display_name: displayName };
}

describe('注册路由', () => {
  it('新用户注册成功（201），重复邮箱 409，弱密码 400', async () => {
    const res = await registerRoute.POST(
      postReq('/api/auth/register', {
        email: 'routea1@test.local',
        username: 'routea_one',
        password: 'StrongPass123',
        display_name: 'Route A One',
      }),
    );
    expect(res.status).toBe(201);
    const body = await readJson(res);
    const pubId = String(((body.user as Record<string, unknown> | undefined)?.public_id ?? ''));
    expect(pubId).toMatch(/^MN[0-9]{8}$/);
    expect(JSON.stringify(body)).not.toContain('password_hash');

    const dup = await registerRoute.POST(
      postReq('/api/auth/register', {
        email: 'routea1@test.local',
        username: 'routea_other',
        password: 'StrongPass123',
        display_name: 'Dup',
      }),
    );
    expect(dup.status).toBe(409);

    const weak = await registerRoute.POST(
      postReq('/api/auth/register', {
        email: 'routea2@test.local',
        username: 'routea_two',
        password: 'short',
        display_name: 'Weak',
      }),
    );
    expect(weak.status).toBe(400);
  });
});

describe('登录失败锁号（5 次错 → 423）', () => {
  it('连续 5 次错密码后第 6 次返回 ACCOUNT_LOCKED', async () => {
    mkUser('lockme@test.local', 'lockme_user', 'Lock Me');
    for (let i = 0; i < 5; i++) {
      const r = await loginRoute.POST(
        postReq('/api/auth/login', { email: 'lockme@test.local', password: 'WrongPass123' }),
      );
      expect(r.status).toBe(401);
    }
    const locked = await loginRoute.POST(
      postReq('/api/auth/login', { email: 'lockme@test.local', password: 'WrongPass123' }),
    );
    expect(locked.status).toBe(423);
    expect((await readJson(locked)).code).toBe('ACCOUNT_LOCKED');
    // 锁号期间正确密码同样拒绝。
    const correctWhileLocked = await loginRoute.POST(
      postReq('/api/auth/login', { email: 'lockme@test.local', password: 'StrongPass123' }),
    );
    expect(correctWhileLocked.status).toBe(423);
  });
});

describe('P0-S2：access token 15 分钟过期，refresh 仍可用', () => {
  it('新建会话写 access_expires_at（约 +15 分钟）；过期后 verify 失败，refresh 仍可轮换', () => {
    const u = mkUser('s2@test.local', 's2_user', 'S Two');
    const tokens = auth.createSession(u.id);
    expect(auth.verifyAccessToken(tokens.accessToken)).not.toBeNull();
    const d = dbMod.getDb();
    const row = d
      .prepare('SELECT access_expires_at, expires_at, created_at FROM user_sessions WHERE user_id = ?')
      .get(u.id) as { access_expires_at: string; expires_at: string; created_at: string };
    expect(row.access_expires_at).toBeTruthy();
    const gapMin = (new Date(row.access_expires_at).getTime() - new Date(row.created_at).getTime()) / 60000;
    expect(gapMin).toBeGreaterThanOrEqual(14);
    expect(gapMin).toBeLessThanOrEqual(16);
    // 模拟 16 分钟后：access 过期、refresh 未过期。
    d.prepare("UPDATE user_sessions SET access_expires_at = datetime('now', '-16 minutes') WHERE user_id = ?").run(u.id);
    expect(auth.verifyAccessToken(tokens.accessToken)).toBeNull();
    const rotated = auth.rotateRefreshToken(tokens.refreshToken);
    expect(rotated.ok).toBe(true);
    if (rotated.ok) {
      expect(auth.verifyAccessToken(rotated.tokens.accessToken)).not.toBeNull();
    }
  });
});

describe('P0-S1：非成员收不到会话消息', () => {
  it('isMember 对非成员为 false；hubPruneConversation 摘掉非成员订阅后广播不到他', () => {
    const a = mkUser('s1a@test.local', 's1a_user', 'S1 A');
    const b = mkUser('s1b@test.local', 's1b_user', 'S1 B');
    const c = mkUser('s1c@test.local', 's1c_user', 'S1 C');
    const conv = users.getOrCreateDirect(a.id, b.id);
    expect(chat.isMember(conv, a.id)).toBe(true);
    expect(chat.isMember(conv, c.id)).toBe(false);

    const sentA: string[] = [];
    const sentC: string[] = [];
    const wsA = { readyState: 1, send: (s: string) => sentA.push(s) } as unknown as ServerWebSocket;
    const wsC = { readyState: 1, send: (s: string) => sentC.push(s) } as unknown as ServerWebSocket;
    realtime.hubRegister(wsA, a.id);
    realtime.hubRegister(wsC, c.id);
    realtime.hubSubscribe(wsA, conv);
    realtime.hubSubscribe(wsC, conv);
    // 模拟服务端轮询前的剪枝：成员集合只有 A、B。
    realtime.hubPruneConversation(conv, new Set([a.id, b.id]));
    sentA.length = 0;
    sentC.length = 0;
    realtime.hubBroadcastToConversation(conv, 'message.new', { conversation_id: conv });
    expect(sentA.length).toBe(1);
    expect(sentC.length).toBe(0);
    realtime.hubUnregister(wsA);
    realtime.hubUnregister(wsC);
  });
});

describe('搜索 LIKE 转义（B-4）', () => {
  it('escapeLike 转义 % _ \\；搜 "100%" 只命中字面含 100% 的昵称', async () => {
    expect(users.escapeLike('a%b_c\\d')).toBe('a\\%b\\_c\\\\d');
    const u1 = mkUser('pct1@test.local', 'pct_one', '100% 折扣');
    const u2 = mkUser('pct2@test.local', 'pct_two', '100X 折扣');
    void u1;
    void u2;
    asUser(mkUser('searcher@test.local', 'searcher_u', 'Searcher'));
    const res = await searchRoute.GET(getReq('/api/users/search?q=100%25'));
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const names = (body.users as { display_name: string }[]).map((x) => x.display_name);
    expect(names).toContain('100% 折扣');
    expect(names).not.toContain('100X 折扣');
  });
});

describe('好友申请：发 / 反向重复 / 接受 / 拒绝（B-8）', () => {
  it('A→B 发申请；B 反向再发得 409；B 接受后双向好友；C→D 拒绝后不是好友', async () => {
    const alice = mkUser('fr-a@test.local', 'fr_alice', 'FR Alice');
    const bob = mkUser('fr-b@test.local', 'fr_bob', 'FR Bob');
    const carol = mkUser('fr-c@test.local', 'fr_carol', 'FR Carol');
    const dave = mkUser('fr-d@test.local', 'fr_dave', 'FR Dave');

    asUser(alice);
    const send = await friendsRoute.POST(postReq('/api/friends', { target_id: bob.id }));
    expect(send.status).toBe(201);
    const sendBody = await readJson(send);
    const reqId = String(sendBody.id ?? sendBody.request_id ?? '');
    expect(reqId).toBeTruthy();

    // B-8：B 反向再发同一对申请 → 409 ALREADY_PENDING。
    asUser(bob);
    const reverse = await friendsRoute.POST(postReq('/api/friends', { target_id: alice.id }));
    expect(reverse.status).toBe(409);
    expect((await readJson(reverse)).code).toBe('ALREADY_PENDING');

    // B 接受：双向 contacts 建立。
    const accept = await respondRoute.POST(postReq(`/api/friends/requests/${reqId}/respond`, { action: 'accept' }), {
      params: Promise.resolve({ id: reqId }),
    });
    expect(accept.status).toBe(200);
    expect(users.areFriends(alice.id, bob.id)).toBe(true);

    // C→D 发申请，D 拒绝。
    asUser(carol);
    const send2 = await friendsRoute.POST(postReq('/api/friends', { target_id: dave.id }));
    expect(send2.status).toBe(201);
    const send2Body = await readJson(send2);
    const reqId2 = String(send2Body.request_id ?? send2Body.id ?? '');
    asUser(dave);
    const reject = await respondRoute.POST(postReq(`/api/friends/requests/${reqId2}/respond`, { action: 'reject' }), {
      params: Promise.resolve({ id: reqId2 }),
    });
    expect(reject.status).toBe(200);
    expect(users.areFriends(carol.id, dave.id)).toBe(false);
  });
});

describe('发文字 / 拉历史 / 未读清零（B-3 游标）', () => {
  it('文字可发、非文字 400；历史按 (created_at, id) 翻页不丢同毫秒消息；已读后未读清零', async () => {
    const alice = mkUser('msg-a@test.local', 'msg_alice', 'MSG Alice');
    const bob = mkUser('msg-b@test.local', 'msg_bob', 'MSG Bob');
    const conv = users.getOrCreateDirect(alice.id, bob.id);

    asUser(alice);
    const sent = await messagesRoute.POST(
      postReq(`/api/conversations/${conv}/messages`, { type: 'text', body: '你好 Bob' }),
      { params: Promise.resolve({ id: conv }) },
    );
    expect(sent.status).toBe(201);
    expect((await readJson(sent)).message).toBeTruthy();

    // Route A：非文字消息服务端拒绝。
    const img = await messagesRoute.POST(
      postReq(`/api/conversations/${conv}/messages`, { type: 'image', body: '', attachment_id: 'x' }),
      { params: Promise.resolve({ id: conv }) },
    );
    expect(img.status).toBe(400);
    expect((await readJson(img)).code).toBe('FEATURE_DISABLED');

    // 同毫秒 3 条消息（直接写库，模拟高并发同毫秒写入）。
    // 时间戳取昨天，避免干扰后面的“已读后未读清零”断言。
    const d = dbMod.getDb();
    const ts = '2026-12-08T10:00:00.000Z';
    for (const suffix of ['a', 'b', 'c']) {
      const id = `01K${suffix}0000000000000000000${suffix}`;
      d.prepare(
        `INSERT INTO messages (id, conversation_id, sender_id, client_message_id, type, body, is_edited, is_recalled, moderation_hidden, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'text', ?, 0, 0, 0, ?, ?)`,
      ).run(id, conv, alice.id, `cm-${suffix}`, `同毫秒-${suffix}`, ts, ts);
    }
    asUser(bob);
    const page1 = await messagesRoute.GET(getReq(`/api/conversations/${conv}/messages?limit=2`), {
      params: Promise.resolve({ id: conv }),
    });
    const msgs1 = (await readJson(page1)).messages as { id: string }[];
    expect(msgs1.length).toBe(2);
    // 以最旧一条的 (created_at, id) 翻页：同毫秒的其余消息不应被跳过。
    const oldest = msgs1[0];
    const all = d
      .prepare('SELECT id, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC')
      .all(conv) as { id: string; created_at: string }[];
    const idx = all.findIndex((m) => m.id === oldest.id);
    const page2 = await messagesRoute.GET(
      getReq(
        `/api/conversations/${conv}/messages?limit=50&before=${encodeURIComponent(all[idx].created_at)}&before_id=${encodeURIComponent(all[idx].id)}`,
      ),
      { params: Promise.resolve({ id: conv }) },
    );
    const msgs2 = (await readJson(page2)).messages as { id: string }[];
    const seen = new Set([...msgs1.map((m) => m.id), ...msgs2.map((m) => m.id)]);
    expect(seen.size).toBe(all.length);

    // 未读：Bob 打开前有未读，POST /read 后清零。
    const before = channelsLib.listUserConversations(bob.id).find((c) => String(c.id) === conv);
    expect(Number(before?.unread_count ?? 0)).toBeGreaterThan(0);
    const read = await readRoute.POST(getReq(`/api/conversations/${conv}/read`), {
      params: Promise.resolve({ id: conv }),
    });
    expect(read.status).toBe(200);
    const after = channelsLib.listUserConversations(bob.id).find((c) => String(c.id) === conv);
    expect(Number(after?.unread_count ?? -1)).toBe(0);
  });
});

describe('改资料仅自己（B-11 region 限 32 字）', () => {
  it('改别人资料 403；自己 region 超 32 字 400，32 字以内 200', async () => {
    const alice = mkUser('prof-a@test.local', 'prof_alice', 'PROF Alice');
    const bob = mkUser('prof-b@test.local', 'prof_bob', 'PROF Bob');
    asUser(alice);
    const other = await usersPatchRoute.PATCH(
      postReq(`/api/users/${bob.id}`, { display_name: 'Hacked' }),
      { params: Promise.resolve({ id: bob.id }) },
    );
    expect(other.status).toBe(403);
    const tooLong = await usersPatchRoute.PATCH(
      postReq(`/api/users/${alice.id}`, { region: 'x'.repeat(33) }),
      { params: Promise.resolve({ id: alice.id }) },
    );
    expect(tooLong.status).toBe(400);
    const ok = await usersPatchRoute.PATCH(
      postReq(`/api/users/${alice.id}`, { region: '广东惠州' }),
      { params: Promise.resolve({ id: alice.id }) },
    );
    expect(ok.status).toBe(200);
  });
});

describe('退出：revokeSessionByAccess 吊销后 token 失效', () => {
  it('吊销 access token 后 verifyAccessToken 返回 null', () => {
    const u = mkUser('logout@test.local', 'logout_user', 'Logout U');
    const tokens = auth.createSession(u.id);
    expect(auth.verifyAccessToken(tokens.accessToken)).not.toBeNull();
    expect(auth.revokeSessionByAccess(tokens.accessToken)).toBe(true);
    expect(auth.verifyAccessToken(tokens.accessToken)).toBeNull();
  });
});

describe('Step 3：proxy 拦截已停用功能的写操作', () => {
  it('POST /api/calls|groups|bots|channels|stickers|reports|folders|upload → 404 FEATURE_DISABLED；GET 与核心路由放行', () => {
    const blocked = ['/api/calls', '/api/groups', '/api/bots', '/api/channels', '/api/stickers/send', '/api/reports', '/api/folders', '/api/upload'];
    for (const p of blocked) {
      const res = proxyMod.proxy(new NextRequest(`http://localhost${p}`, { method: 'POST' }));
      expect(res.status).toBe(404);
    }
    // GET 不拦（只读历史仍可看）。
    expect(proxyMod.proxy(new NextRequest('http://localhost/api/calls', { method: 'GET' })).status).not.toBe(404);
    // 核心路由不拦：发消息与改名。
    expect(proxyMod.proxy(new NextRequest('http://localhost/api/conversations', { method: 'POST' })).status).not.toBe(404);
    expect(proxyMod.proxy(new NextRequest('http://localhost/api/users/me/username', { method: 'POST' })).status).not.toBe(404);
  });
});

describe('S3/S4：默认不自动建演示账号', () => {
  it('SEED_DEMO 未设置时 ensureSeed 不建任何演示账号', async () => {
    await seedMod.ensureSeed();
    const d = dbMod.getDb();
    const n = d.prepare("SELECT count(*) AS n FROM users WHERE email IN ('alice@demo.local', 'bob@demo.local')").get() as { n: number };
    expect(n.n).toBe(0);
  });
});
