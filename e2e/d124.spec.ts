import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// D1/D2/D4 回归（2026-11-13 修复后新增；不在主 testMatch 中，用
// playwright.d4.config.ts 单独跑，避免与全量套件抢登录限流桶）。
// 数据：演示种子 Alice/Bob/Charlie；每个用例结束清理自己建的频道/群组与通话。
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

test.describe('D1/D2/D4 回归', () => {
  test('D1 群聊头栏显示群名（非“会话”）', async ({ browser }) => {
    const alice = await loginContext(browser, 'alice@demo.local');
    const name = `D1群 ${Date.now()}`;
    const res = await alice.page.request.post('/api/groups', { data: { title: name } });
    expect(res.status()).toBe(201);
    const { group } = (await res.json()) as { group: { id: string; conversation_id: string } };
    try {
      await alice.page.goto(`/chats/${group.conversation_id}`);
      await expect(alice.page.locator('header.sticky', { hasText: name })).toBeVisible({ timeout: 10000 });
      await expect(alice.page.locator('header.sticky')).not.toContainText('会话');
    } finally {
      await alice.page.request.delete(`/api/groups/${group.id}`).catch(() => {});
      await alice.ctx.close();
    }
  });

  test('D1 频道头栏显示频道名（频道主）', async ({ browser }) => {
    const alice = await loginContext(browser, 'alice@demo.local');
    const title = `D1频道 ${Date.now()}`;
    const res = await alice.page.request.post('/api/channels', { data: { title } });
    expect(res.status()).toBe(201);
    const { channel } = (await res.json()) as { channel: { id: string; conversation_id: string } };
    try {
      await alice.page.goto(`/chats/${channel.conversation_id}`);
      await expect(alice.page.locator('header.sticky', { hasText: title })).toBeVisible({ timeout: 10000 });
    } finally {
      await alice.page.request.delete(`/api/channels/${channel.id}`).catch(() => {});
      await alice.ctx.close();
    }
  });

  test('D2 订阅者打开频道窗口可见帖子 + 标题；未订阅者见无权查看且看不到帖子', async ({ browser }) => {
    const alice = await loginContext(browser, 'alice@demo.local');
    const bob = await loginContext(browser, 'bob@demo.local');
    const charlie = await loginContext(browser, 'charlie@demo.local');
    const title = `D2频道 ${Date.now()}`;
    const postBody = `D2帖子 ${Date.now()}`;
    const res = await alice.page.request.post('/api/channels', { data: { title } });
    expect(res.status()).toBe(201);
    const { channel } = (await res.json()) as { channel: { id: string; conversation_id: string } };
    try {
      const posted = await alice.page.request.post(`/api/channels/${channel.id}/posts`, {
        data: { body: postBody },
      });
      expect(posted.status()).toBe(201);
      const sub = await bob.page.request.post(`/api/channels/${channel.id}/subscribe`, { data: {} });
      expect(sub.status(), await sub.text()).toBe(201);
      // 订阅者：窗口打开，帖子与标题可见，只读提示可见，无输入框
      await bob.page.goto(`/chats/${channel.conversation_id}`);
      await expect(bob.page.locator(`text=${postBody}`)).toBeVisible({ timeout: 10000 });
      await expect(bob.page.locator('header.sticky', { hasText: title })).toBeVisible({ timeout: 10000 });
      await expect(bob.page.locator('text=仅频道管理员可发帖')).toBeVisible();
      await expect(bob.page.locator('textarea')).toHaveCount(0);
      // 未订阅者：无权查看，帖子内容不泄露
      await charlie.page.goto(`/chats/${channel.conversation_id}`);
      await expect(charlie.page.locator('text=无权查看该会话')).toBeVisible({ timeout: 10000 });
      await expect(charlie.page.locator(`text=${postBody}`)).toHaveCount(0);
      await expect(charlie.page.locator(`text=${title}`)).toHaveCount(0);
      // K5 回归：API 层同等设防（公开频道也一样）。未订阅者直接调帖子接口
      // 须 403 且响应体不得含帖子内容与频道标题；频道详情接口亦 403。
      const deniedPosts = await charlie.page.request.get(`/api/channels/${channel.id}/posts`);
      expect(deniedPosts.status()).toBe(403);
      const deniedBody = await deniedPosts.text();
      expect(deniedBody).not.toContain(postBody);
      expect(deniedBody).not.toContain(title);
      const deniedDetail = await charlie.page.request.get(`/api/channels/${channel.id}`);
      expect(deniedDetail.status()).toBe(403);
      expect(await deniedDetail.text()).not.toContain(title);
      // 订阅者与频道主经 API 仍可读
      const bobPosts = await bob.page.request.get(`/api/channels/${channel.id}/posts`);
      expect(bobPosts.status()).toBe(200);
      expect(await bobPosts.text()).toContain(postBody);
      const alicePosts = await alice.page.request.get(`/api/channels/${channel.id}/posts`);
      expect(alicePosts.status()).toBe(200);
      expect(await alicePosts.text()).toContain(postBody);
    } finally {
      await bob.page.request.delete(`/api/channels/${channel.id}/subscribe`).catch(() => {});
      await alice.page.request.delete(`/api/channels/${channel.id}`).catch(() => {});
      await alice.ctx.close();
      await bob.ctx.close();
      await charlie.ctx.close();
    }
  });

  test('D4 Alice 拨打视频 -> Bob 来电弹窗出现 -> Bob 接听 -> 双方进入通话中；再挂断', async ({ browser }) => {
    const alice = await loginContext(browser, 'alice@demo.local');
    const bob = await loginContext(browser, 'bob@demo.local');
    try {
      const convs = await bob.page.request.get('/api/conversations');
      expect(convs.ok()).toBeTruthy();
      const { conversations } = (await convs.json()) as {
        conversations: { id: string; peer: { display_name: string } | null }[];
      };
      const direct = conversations.find((c) => c.peer?.display_name?.startsWith('Alice'));
      expect(direct, '未找到 Bob-Alice 演示会话').toBeTruthy();
      const convId = direct!.id;
      await bob.page.goto(`/chats/${convId}`);
      await expect(bob.page.locator('textarea')).toBeVisible({ timeout: 10000 });
      await bob.page.waitForTimeout(2000);
      await alice.page.goto(`/chats/${convId}`);
      await expect(alice.page.locator('textarea')).toBeVisible({ timeout: 10000 });
      await alice.page.waitForTimeout(1000);
      await alice.page.click('button[aria-label="视频通话"]', { timeout: 10000 });
      await expect(alice.page.locator('text=正在呼叫对方')).toBeVisible({ timeout: 10000 });
      // 来电弹窗（D4 核心断言）
      await expect(bob.page.locator('button:has-text("接听")')).toBeVisible({ timeout: 10000 });
      await expect(bob.page.locator('text=来电')).toBeVisible({ timeout: 10000 });
      // Bob 接听 -> 双方进入通话中
      await bob.page.click('button:has-text("接听")');
      await expect(bob.page.locator('text=视频通话 ·')).toBeVisible({ timeout: 10000 });
      await expect(alice.page.locator('text=视频通话 ·')).toBeVisible({ timeout: 15000 });
      // Bob 挂断 -> 双方弹窗消失
      await bob.page.click('button:has-text("挂断")');
      await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(0, { timeout: 10000 });
      await expect(alice.page.locator('text=正在呼叫对方')).toHaveCount(0, { timeout: 10000 });
    } finally {
      await endLiveCalls(alice.page).catch(() => {});
      await alice.ctx.close();
      await bob.ctx.close();
    }
  });

  test('D4 拒接流程：Bob 拒接后双方弹窗消失', async ({ browser }) => {
    const alice = await loginContext(browser, 'alice@demo.local');
    const bob = await loginContext(browser, 'bob@demo.local');
    try {
      const convs = await bob.page.request.get('/api/conversations');
      const { conversations } = (await convs.json()) as {
        conversations: { id: string; peer: { display_name: string } | null }[];
      };
      const convId = conversations.find((c) => c.peer?.display_name?.startsWith('Alice'))!.id;
      await bob.page.goto(`/chats/${convId}`);
      await expect(bob.page.locator('textarea')).toBeVisible({ timeout: 10000 });
      await bob.page.waitForTimeout(2000);
      await alice.page.goto(`/chats/${convId}`);
      await expect(alice.page.locator('textarea')).toBeVisible({ timeout: 10000 });
      await alice.page.click('button[aria-label="语音通话"]', { timeout: 10000 });
      await expect(alice.page.locator('text=正在呼叫对方')).toBeVisible({ timeout: 10000 });
      await expect(bob.page.locator('button:has-text("接听")')).toBeVisible({ timeout: 10000 });
      await bob.page.click('button:has-text("拒接")');
      await expect(bob.page.locator('button:has-text("接听")')).toHaveCount(0, { timeout: 10000 });
      await expect(alice.page.locator('text=正在呼叫对方')).toHaveCount(0, { timeout: 10000 });
    } finally {
      await endLiveCalls(alice.page).catch(() => {});
      await alice.ctx.close();
      await bob.ctx.close();
    }
  });
});
