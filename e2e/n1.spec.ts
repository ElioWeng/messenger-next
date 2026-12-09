import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// N1 回归（2026-11-13 修复后新增；不在主 testMatch 中，用
// playwright.n1.config.ts 单独跑，避免与全量套件抢登录限流桶）。
// 数据：演示种子 Alice/Bob/Charlie；全文件只登录 2 次（beforeAll 共享
// 上下文），每个用例结束清理自己建的频道与通话。
const BASE = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000';
const CHROME = `${process.env.HOME}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;

test.use({
  launchOptions: {
    executablePath: CHROME,
    args: [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
    ],
  },
});

async function loginContext(browser: Browser, email: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const res = await ctx.request.post(`${BASE}/api/auth/login`, {
    data: { email, password: 'DemoPass123' },
  });
  expect(res.ok(), `登录失败 ${email}: ${res.status()} ${await res.text()}`).toBeTruthy();
  const m = (res.headers()['set-cookie'] || '').match(/mn_access=([^;]+)/);
  expect(m, '未拿到 mn_access').toBeTruthy();
  await ctx.addCookies([
    { name: 'mn_access', value: decodeURIComponent(m![1]), domain: 'localhost', path: '/' },
  ]);
  return { ctx, page: await ctx.newPage() };
}

async function endLiveCalls(page: Page) {
  const list = await page.request.get('/api/calls?limit=10');
  if (!list.ok()) return;
  const { calls } = (await list.json()) as { calls: { id: string; status: string }[] };
  for (const c of calls) {
    if (c.status === 'ringing' || c.status === 'ongoing') {
      await page.request.post(`/api/calls/${c.id}/end`).catch(() => {});
    }
  }
}

test.describe('N1 列表页/非会话页来电回归', () => {
  test.describe.configure({ mode: 'serial' });
  let alice: { ctx: BrowserContext; page: Page };
  let bob: { ctx: BrowserContext; page: Page };
  let abId = '';
  let groupId = '';
  let groupConvId = '';

  test.beforeAll(async ({ browser }) => {
    alice = await loginContext(browser, 'alice@demo.local');
    bob = await loginContext(browser, 'bob@demo.local');
    const convs = await bob.page.request.get('/api/conversations');
    expect(convs.ok()).toBeTruthy();
    const { conversations } = (await convs.json()) as {
      conversations: { id: string; peer: { display_name: string } | null }[];
    };
    abId = conversations.find((c) => c.peer?.display_name?.startsWith('Alice'))!.id;
    expect(abId, '未找到 Bob-Alice 演示会话').toBeTruthy();
    // Bob 没有第二个 1v1 会话（种子只有 Alice-Bob / Alice-Charlie）：
    // “其他会话页”用 Bob 新建的群组会话页（真实的另一个会话）。
    const gRes = await bob.page.request.post('/api/groups', { data: { title: `N1群 ${Date.now()}` } });
    expect(gRes.status()).toBe(201);
    const { group } = (await gRes.json()) as { group: { id: string; conversation_id: string } };
    groupId = group.id;
    groupConvId = group.conversation_id;
  });

  test.afterAll(async () => {
    await endLiveCalls(alice.page).catch(() => {});
    if (groupId) await bob.page.request.delete(`/api/groups/${groupId}`).catch(() => {});
    await alice.ctx.close().catch(() => {});
    await bob.ctx.close().catch(() => {});
  });

  test.afterEach(async () => {
    await endLiveCalls(alice.page).catch(() => {});
  });

  async function aliceDial(type: 'audio' | 'video') {
    await alice.page.goto(`/chats/${abId}`);
    await expect(alice.page.locator('textarea')).toBeVisible({ timeout: 10000 });
    await alice.page.click(`button[aria-label="${type === 'video' ? '视频通话' : '语音通话'}"]`, { timeout: 10000 });
    await expect(alice.page.locator('text=正在呼叫对方')).toBeVisible({ timeout: 10000 });
  }

  test('N1 Bob 在 /chats 列表页：来电弹窗出现且只弹一个，接听进通话中，挂断', async () => {
    await bob.page.goto('/chats');
    await bob.page.waitForTimeout(2500); // 等 fetchMe + 全局 WS 建连
    await aliceDial('video');
    await expect(bob.page.locator('button:has-text("接听")')).toBeVisible({ timeout: 10000 });
    await expect(bob.page.locator('text=来电')).toBeVisible({ timeout: 10000 });
    await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(1);
    await bob.page.screenshot({ path: 'e2e/screenshots/n1-spec-list-incoming-bob-light-desktop-2r3.png' });
    await bob.page.click('button:has-text("接听")');
    await expect(bob.page.locator('text=视频通话 ·')).toBeVisible({ timeout: 10000 });
    await expect(alice.page.locator('text=视频通话 ·')).toBeVisible({ timeout: 15000 });
    expect(bob.page.url()).toContain(`/chats/${abId}`);
    await bob.page.click('button:has-text("挂断")');
    await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(0, { timeout: 10000 });
    await expect(alice.page.locator('text=正在呼叫对方')).toHaveCount(0, { timeout: 10000 });
  });

  test('N1 Bob 在 /chats 列表页：语音来电拒接后双方弹窗消失', async () => {
    await bob.page.goto('/chats');
    await bob.page.waitForTimeout(1500);
    await aliceDial('audio');
    await expect(bob.page.locator('button:has-text("接听")')).toBeVisible({ timeout: 10000 });
    await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(1);
    await bob.page.click('button:has-text("拒接")');
    await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(0, { timeout: 10000 });
    await expect(alice.page.locator('text=正在呼叫对方')).toHaveCount(0, { timeout: 10000 });
  });

  test('N1 Bob 在其他会话页（群组会话）：来电弹窗出现且只弹一个', async () => {
    await bob.page.goto(`/chats/${groupConvId}`);
    await expect(bob.page.locator('textarea')).toBeVisible({ timeout: 10000 });
    await bob.page.waitForTimeout(1500);
    await aliceDial('audio');
    await expect(bob.page.locator('button:has-text("接听")')).toBeVisible({ timeout: 10000 });
    await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(1);
    await bob.page.click('button:has-text("拒接")');
    await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(0, { timeout: 10000 });
  });

  test('N1 Bob 在频道页：来电弹窗出现且只弹一个', async () => {
    const res = await alice.page.request.post('/api/channels', { data: { title: `N1频道 ${Date.now()}` } });
    expect(res.status()).toBe(201);
    const { channel } = (await res.json()) as { channel: { id: string; conversation_id: string } };
    try {
      await bob.page.goto(`/chats/${channel.conversation_id}`);
      await expect(bob.page.locator('text=无权查看该会话')).toBeVisible({ timeout: 10000 });
      await bob.page.waitForTimeout(1000);
      await aliceDial('video');
      await expect(bob.page.locator('button:has-text("接听")')).toBeVisible({ timeout: 10000 });
      await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(1);
      await bob.page.click('button:has-text("拒接")');
      await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(0, { timeout: 10000 });
    } finally {
      await alice.page.request.delete(`/api/channels/${channel.id}`).catch(() => {});
    }
  });

  test('N1 未登录页（/login）无来电弹窗', async ({ browser }) => {
    const anon = await browser.newContext();
    const anonPage = await anon.newPage();
    try {
      await anonPage.goto('/login');
      await anonPage.waitForTimeout(1500);
      await bob.page.goto('/chats');
      await bob.page.waitForTimeout(1500);
      await aliceDial('audio');
      await expect(bob.page.locator('button:has-text("接听")')).toBeVisible({ timeout: 10000 });
      await anonPage.waitForTimeout(2000);
      await expect(anonPage.locator('button:has-text("接听")')).toHaveCount(0);
    } finally {
      await anon.close();
    }
  });

  test('D4 不回归：Bob 在会话页内来电弹窗仍正常且只弹一个', async () => {
    await bob.page.goto(`/chats/${abId}`);
    await expect(bob.page.locator('textarea')).toBeVisible({ timeout: 10000 });
    await bob.page.waitForTimeout(2000);
    await aliceDial('video');
    await expect(bob.page.locator('button:has-text("接听")')).toBeVisible({ timeout: 10000 });
    await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(1);
    await bob.page.click('button:has-text("接听")');
    await expect(bob.page.locator('text=视频通话 ·')).toBeVisible({ timeout: 10000 });
    await expect(alice.page.locator('text=视频通话 ·')).toBeVisible({ timeout: 15000 });
    await bob.page.click('button:has-text("挂断")');
    await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(0, { timeout: 10000 });
    await expect(alice.page.locator('text=正在呼叫对方')).toHaveCount(0, { timeout: 10000 });
  });
});
