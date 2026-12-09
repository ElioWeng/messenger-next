// Phase 2 calls E2E — 1v1 voice/video calls (local P2P WebRTC).
//
// RUN: 本文件已在 playwright.config.ts desktop 项目的 testMatch 内，
//   npx playwright test e2e/calls.spec.ts --project=desktop
//   （webServer 先 build 再起生产服务器；globalSetup 登录 1 次，
//   本文件另登录 Alice + Bob 共 2 次，在 10 次/10 分钟桶内）。
// 覆盖：
//   1. REST 生命周期 Alice -> Bob (create/accept/decline/end + history).
//   2. /calls history page renders the created record.
//   3. In-page WebRTC loopback with fake media devices（仅验证浏览器
//      假媒体栈；本沙箱 UDP 被拦截时该用例会失败，属环境限制，见报告）。
//   4. getDisplayMedia environment probe (headless Chromium normally
//      lacks it — recorded, not faked).
// 注意：CallOverlay 已由协调员挂进 ChatWindow（去电）与根布局的
// GlobalCallListener（来电）；本文件仍用 REST + 回环探针，不点拨打按钮。
// Test data: demo seeds Alice/Bob only (no seed changes). Every test ends
// any live call it created so a failed run cannot leave a ringing row
// that makes later runs 409 CALL_BUSY.

import { test, expect, request as pwRequest, type APIRequestContext } from '@playwright/test';

// Fake media devices (Chromium): no real camera/mic needed, permission
// prompts auto-accepted. T3 修正（2026-11-13）：本文件的 test.use 会
// 整体覆盖项目配置的 launchOptions，必须带上与配置相同的 executablePath
//（full chromium-1254），否则回落到未安装的 chromium_headless_shell-1254。
test.use({
  launchOptions: {
    executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
    ],
  },
});

const BASE = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000';
const ALICE = { email: 'alice@demo.local', password: 'DemoPass123' };
const BOB = { email: 'bob@demo.local', password: 'DemoPass123' };

async function loginAs(user: { email: string; password: string }): Promise<APIRequestContext> {
  const ctx = await pwRequest.newContext({ baseURL: BASE });
  const res = await ctx.post('/api/auth/login', { data: user });
  expect(res.ok(), `登录失败 ${user.email}: ${res.status()} ${await res.text()}`).toBeTruthy();
  return ctx;
}

async function endLiveCalls(ctx: APIRequestContext) {
  const list = await ctx.get('/api/calls?limit=50');
  if (!list.ok()) return;
  const { calls } = (await list.json()) as { calls: { id: string; status: string }[] };
  for (const c of calls) {
    if (c.status === 'ringing' || c.status === 'ongoing') {
      await ctx.post(`/api/calls/${c.id}/end`).catch(() => {});
    }
  }
}

async function myConversationId(ctx: APIRequestContext): Promise<string> {
  const res = await ctx.get('/api/conversations');
  expect(res.ok()).toBeTruthy();
  const { conversations } = (await res.json()) as { conversations: { id: string; peer: { display_name: string } | null }[] };
  const direct = conversations.find((c) => c.peer?.display_name?.startsWith('Bob') || c.peer?.display_name?.startsWith('Alice'));
  expect(direct, '未找到 Alice-Bob 演示会话').toBeTruthy();
  return direct!.id;
}

test.describe('通话 REST 生命周期（Alice <-> Bob）', () => {
  let alice: APIRequestContext;
  let bob: APIRequestContext;
  let convId: string;

  test.beforeAll(async () => {
    alice = await loginAs(ALICE);
    bob = await loginAs(BOB);
    convId = await myConversationId(alice);
    await endLiveCalls(alice);
    await endLiveCalls(bob);
  });

  test.afterAll(async () => {
    await endLiveCalls(alice).catch(() => {});
    await endLiveCalls(bob).catch(() => {});
    await alice.dispose().catch(() => {});
    await bob.dispose().catch(() => {});
  });

  test('Alice 发起视频通话 -> Bob 看到 ringing -> Bob 拒接 -> 双方记录为 declined', async () => {
    const bobMe = await (await bob.get('/api/auth/me')).json();
    const created = await alice.post('/api/calls', {
      data: { conversation_id: convId, callee_id: bobMe.user.id, type: 'video' },
    });
    expect(created.status(), await created.text()).toBe(201);
    const { call } = (await created.json()) as { call: { id: string; status: string } };
    expect(call.status).toBe('ringing');

    const bobList = await bob.get('/api/calls?limit=10');
    const bobCalls = ((await bobList.json()) as { calls: { id: string; status: string }[] }).calls;
    expect(bobCalls.some((c) => c.id === call.id && c.status === 'ringing')).toBeTruthy();

    const declined = await bob.post(`/api/calls/${call.id}/decline`);
    expect(declined.status()).toBe(200);
    expect(((await declined.json()) as { call: { status: string } }).call.status).toBe('declined');

    const aliceList = await alice.get('/api/calls?limit=10');
    const aliceCalls = ((await aliceList.json()) as { calls: { id: string; status: string }[] }).calls;
    expect(aliceCalls.some((c) => c.id === call.id && c.status === 'declined')).toBeTruthy();
  });

  test('接听 -> 挂断：ongoing -> ended，duration_seconds >= 0', async () => {
    const bobMe = await (await bob.get('/api/auth/me')).json();
    const created = await alice.post('/api/calls', {
      data: { conversation_id: convId, callee_id: bobMe.user.id, type: 'audio' },
    });
    expect(created.status()).toBe(201);
    const { call } = (await created.json()) as { call: { id: string } };
    const accepted = await bob.post(`/api/calls/${call.id}/accept`);
    expect(accepted.status()).toBe(200);
    expect(((await accepted.json()) as { call: { status: string } }).call.status).toBe('ongoing');
    const ended = await alice.post(`/api/calls/${call.id}/end`);
    expect(ended.status()).toBe(200);
    const endedCall = ((await ended.json()) as { call: { status: string; duration_seconds: number } }).call;
    expect(endedCall.status).toBe('ended');
    expect(endedCall.duration_seconds).toBeGreaterThanOrEqual(0);
  });

  test('非成员呼叫返回 403（REST 鉴权兜底）', async () => {
    const res = await alice.post('/api/calls', {
      data: { conversation_id: 'no-such-conversation', callee_id: 'no-such-user', type: 'audio' },
    });
    expect([403, 404]).toContain(res.status());
  });
});

test.describe('通话记录页 /calls', () => {
  test('页面渲染通话记录标题与列表（Alice 会话，storageState 复用）', async ({ page }) => {
    await page.goto('/calls');
    await expect(page.getByRole('heading', { name: /通话记录/ })).toBeVisible();
    await expect(page.getByText('传输加密，端到端加密建设中').first()).toBeVisible();
  });
});

test.describe('WebRTC 假媒体回环（仅浏览器栈验证，非应用级双客户端接通）', () => {
  test('同页双 RTCPeerConnection 可接通（fake device）', async ({ page }) => {
    await page.goto('/calls');
    const connected = await page.evaluate(async () => {
      const pc1 = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      const pc2 = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      pc1.onicecandidate = (e) => { if (e.candidate) pc2.addIceCandidate(e.candidate).catch(() => {}); };
      pc2.onicecandidate = (e) => { if (e.candidate) pc1.addIceCandidate(e.candidate).catch(() => {}); };
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      } catch {
        return 'getUserMedia failed';
      }
      stream.getTracks().forEach((t) => pc1.addTrack(t, stream));
      const offer = await pc1.createOffer();
      await pc1.setLocalDescription(offer);
      await pc2.setRemoteDescription(offer);
      const answer = await pc2.createAnswer();
      await pc2.setLocalDescription(answer);
      await pc1.setRemoteDescription(answer);
      const ok = await new Promise<boolean>((resolve) => {
        const done = () => resolve(pc1.connectionState === 'connected' || pc2.connectionState === 'connected');
        pc1.addEventListener('connectionstatechange', done);
        pc2.addEventListener('connectionstatechange', done);
        setTimeout(() => resolve(pc1.connectionState === 'connected' || pc2.connectionState === 'connected'), 15000);
      });
      stream.getTracks().forEach((t) => t.stop());
      pc1.close();
      pc2.close();
      return ok ? 'connected' : `not connected (pc1=${pc1.connectionState} pc2=${pc2.connectionState})`;
    });
    // 如实记录：接通为本地同机 Chromium 假媒体回环；失败时不谎称已验证。
    expect(connected, `WebRTC 回环结果: ${connected}`).toBe('connected');
  });

  test('getDisplayMedia 环境探针（仅记录，不伪造支持结论）', async ({ page }) => {
    await page.goto('/calls');
    const kind = await page.evaluate(() => typeof (navigator.mediaDevices as unknown as { getDisplayMedia?: unknown }).getDisplayMedia);
    // headless Chromium 通常为 'undefined'；如为 'function' 也不代表
    // 应用级屏幕共享已验证（需真人点选共享源）。本用例只记录环境值。
    expect(['undefined', 'function']).toContain(kind);
    test.info().annotations.push({ type: 'getDisplayMedia', description: kind });
  });
});
