import { test, expect, request } from '@playwright/test';

// Phase 2 频道统计与订阅入口 E2E（e2e/channel-stats.spec.ts）。
// 前置：Alice 会话由 globalSetup 的 storageState 提供；Bob 用独立 API 上下文
// 登录（bob@demo.local / DemoPass123，演示种子账号，仅建/删测试频道，不改种子
// 用户本身）。用例自清理：afterAll 删除两个测试频道。
// 注意：本文件未纳入 playwright.config.ts 的 testMatch（desktop/mobile 均未
// 匹配 channel-stats.spec.ts），须接入配置后运行；本次按任务要求未跑 build /
// 全量 Playwright，见 CHANNEL_STATS_REPORT.md（尚未验证）。

const isDesktopProject = (projectName: string) => projectName === 'desktop';
const BOB = { email: 'bob@demo.local', password: 'DemoPass123' };

let bobCtx: Awaited<ReturnType<typeof request.newContext>>;
let bobChannelId = '';
let bobConvId = '';
let aliceChannelId = '';

test.beforeAll(async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', '仅桌面项目');
  bobCtx = await request.newContext({ baseURL: 'http://localhost:3000' });
  const login = await bobCtx.post('/api/auth/login', { data: BOB });
  expect(login.ok()).toBeTruthy();
  // Bob 建公开频道 + 发 2 帖（供 Alice 订阅/退订与非管理员 403 用例）。
  const created = await bobCtx.post('/api/channels', {
    data: { title: 'E2E 统计频道', description: 'Phase 2 E2E', is_public: true },
  });
  expect(created.ok()).toBeTruthy();
  const body = (await created.json()) as { channel: { id: string; conversation_id: string } };
  bobChannelId = body.channel.id;
  bobConvId = body.channel.conversation_id;
  for (const text of ['E2E 第一帖', 'E2E 第二帖']) {
    const p = await bobCtx.post(`/api/channels/${bobChannelId}/posts`, { data: { body: text } });
    expect(p.ok()).toBeTruthy();
  }
});

test.afterAll(async () => {
  if (bobChannelId) await bobCtx.delete(`/api/channels/${bobChannelId}`).catch(() => undefined);
  if (aliceChannelId) await bobCtx.delete(`/api/channels/${aliceChannelId}`).catch(() => undefined);
  await bobCtx?.dispose().catch(() => undefined);
});

test.beforeEach(async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  await page.goto('/chats');
  await page.waitForURL('**/chats**', { timeout: 15000 });
});

test('搜索页取消订阅：订阅数 1→0，按钮变为“订阅”', async ({ page }) => {
  // 前置：Alice 先订阅 Bob 的频道（API），使其出现在搜索结果中。
  const sub = await page.request.post(`/api/channels/${bobChannelId}/subscribe`, { data: {} });
  expect(sub.ok()).toBeTruthy();
  expect(((await sub.json()) as { subscriber_count: number }).subscriber_count).toBe(1);

  await page.goto('/chats/search?q=E2E%20%E7%BB%9F%E8%AE%A1');
  await expect(page.locator('text=E2E 统计频道').first()).toBeVisible({ timeout: 10000 });
  await expect(page.locator('text=1 位订阅者').first()).toBeVisible();
  await page.getByRole('button', { name: '取消订阅' }).first().click();
  await expect(page.getByRole('button', { name: '订阅频道' }).first()).toBeVisible({ timeout: 10000 });
  await expect(page.locator('text=0 位订阅者').first()).toBeVisible();
  const detail = await page.request.get(`/api/channels/${bobChannelId}`);
  expect(((await detail.json()) as { channel: { subscriber_count: number } }).channel.subscriber_count).toBe(0);
});

test('搜索页重新订阅：同一行内点“订阅”，订阅数 0→1', async ({ page }) => {
  // 承接上一个用例的终态（Alice 已退订）；为保证用例独立，先确认未订阅。
  const detail = await page.request.get(`/api/channels/${bobChannelId}`);
  const before = ((await detail.json()) as { channel: { subscriber_count: number; is_subscribed: boolean } }).channel;
  if (before.is_subscribed) {
    await page.request.delete(`/api/channels/${bobChannelId}/subscribe`);
  }
  // 退订后频道不在 /api/channels 列表中：先经 API 订阅一次使其出现，再在 UI 上退订、重订。
  await page.request.post(`/api/channels/${bobChannelId}/subscribe`, { data: {} });
  await page.goto('/chats/search?q=E2E%20%E7%BB%9F%E8%AE%A1');
  await expect(page.locator('text=E2E 统计频道').first()).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: '取消订阅' }).first().click();
  await expect(page.getByRole('button', { name: '订阅频道' }).first()).toBeVisible({ timeout: 10000 });
  // 同一行内（不刷新）重新订阅：按钮应变回“取消订阅”，订阅数回到 1。
  await page.getByRole('button', { name: '订阅频道' }).first().click();
  await expect(page.getByRole('button', { name: '取消订阅' }).first()).toBeVisible({ timeout: 10000 });
  await expect(page.locator('text=1 位订阅者').first()).toBeVisible();
});

test('统计页管理员可见：Alice 自建频道，订阅数/帖均浏览/趋势齐全', async ({ page }) => {
  const created = await page.request.post('/api/channels', {
    data: { title: 'E2E 我的统计频道', is_public: true },
  });
  expect(created.ok()).toBeTruthy();
  const body = (await created.json()) as { channel: { id: string; conversation_id: string } };
  aliceChannelId = body.channel.id;
  for (const text of ['我的第一帖', '我的第二帖']) {
    const p = await page.request.post(`/api/channels/${aliceChannelId}/posts`, { data: { body: text } });
    expect(p.ok()).toBeTruthy();
  }
  // Bob 订阅 + 读帖（每帖计 1 次浏览），使统计非零。
  await bobCtx.post(`/api/channels/${aliceChannelId}/subscribe`, { data: {} });
  const posts = await bobCtx.get(`/api/channels/${aliceChannelId}/posts`);
  expect(posts.ok()).toBeTruthy();

  await page.goto(`/chats/channels/${aliceChannelId}/stats`);
  await expect(page.locator('text=E2E 我的统计频道').first()).toBeVisible({ timeout: 10000 });
  await expect(page.locator('text=订阅数').first()).toBeVisible();
  await expect(page.locator('text=帖均浏览').first()).toBeVisible();
  await expect(page.locator('text=近 7 天浏览趋势').first()).toBeVisible();
  const stats = await page.request.get(`/api/channels/${aliceChannelId}/stats`);
  const s = ((await stats.json()) as {
    stats: { subscriber_count: number; post_count: number; total_views: number; avg_views_per_post: number };
  }).stats;
  expect(s.subscriber_count).toBe(1);
  expect(s.post_count).toBe(2);
  expect(s.total_views).toBe(2);
  expect(s.avg_views_per_post).toBe(1);
});

test('统计页非管理员 403：订阅者打开 Bob 频道统计页见“仅频道管理员可见”', async ({ page }) => {
  const sub = await page.request.post(`/api/channels/${bobChannelId}/subscribe`, { data: {} });
  expect(sub.ok()).toBeTruthy();
  await page.goto(`/chats/channels/${bobChannelId}/stats`);
  await expect(page.locator('text=仅频道管理员可见').first()).toBeVisible({ timeout: 10000 });
  const res = await page.request.get(`/api/channels/${bobChannelId}/stats`);
  expect(res.status()).toBe(403);
});
