import { test, expect } from '@playwright/test';

// E2E: 登录 → 打开与 Bob 的会话 → 发消息 → 编辑 → 撤回（关键流程）
// Uses the seeded demo accounts (alice@demo.local / DemoPass123).
// Screenshots: light/dark desktop + light/dark mobile of the chat window.

const shot = (name: string) => `e2e/screenshots/${name}.png`;

test.beforeEach(async ({ page }) => {
  // 会话由 globalSetup 的 storageState 提供（登录限流 10 次/10 分钟，见 global.setup.ts）；
  // UI 登录另有 e2e/login.spec.ts 单独覆盖。
  await page.goto('/chats');
  await page.waitForURL('**/chats**', { timeout: 15000 });
});

test('发消息 → 编辑 → 撤回（1v1 回归）', async ({ page }) => {
  // Open the seeded 1v1 conversation with Bob.
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForURL('**/chats/**', { timeout: 10000 });
  await expect(page.locator('text=传输加密，端到端加密建设中')).toBeVisible();

  // Send a text message.
  const body = `E2E 测试消息 ${Date.now()}`;
  await page.fill('textarea', body);
  await page.click('button[aria-label="发送"]');
  await expect(page.locator(`text=${body}`)).toBeVisible({ timeout: 10000 });

  // Edit it (within 15 min).
  await page.locator('li', { hasText: body }).locator('button:has-text("⋯")').first().click();
  await page.click('button:has-text("编辑")');
  const edited = body + '（已编辑）';
  await page.fill('textarea', edited);
  await page.click('button:has-text("保存")');
  await expect(page.locator(`text=${edited}`)).toBeVisible({ timeout: 10000 });
  await expect(page.locator('text=已编辑').first()).toBeVisible();

  // Recall it (within 2 min).
  await page.locator('li', { hasText: edited }).locator('button:has-text("⋯")').first().click();
  await page.click('button:has-text("撤回")');
  await expect(page.locator('text=你撤回了一条消息').first()).toBeVisible({ timeout: 10000 });
});

test('截图：浅色桌面聊天窗口', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('mn-theme', 'light'));
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: shot('chat-light-desktop'), fullPage: false });
  await expect(page.locator('textarea')).toBeVisible();
});

test('截图：深色桌面聊天窗口', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('mn-theme', 'dark'));
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: shot('chat-dark-desktop'), fullPage: false });
  await expect(page.locator('textarea')).toBeVisible();
});
