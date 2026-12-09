import { test, expect } from '@playwright/test';

// 唯一的 UI 登录测试：不用 globalSetup 的 storageState（空会话），
// 走真实登录表单。其他用例复用 storageState，避免触发登录限流
// （auth:login 桶 10 次/10 分钟）。

test.use({ storageState: { cookies: [], origins: [] } });

test('登录页可登录（UI 登录）', async ({ page }) => {
  await page.goto('/login');
  await page.fill('input[type="email"]', 'alice@demo.local');
  await page.fill('input[type="password"]', 'DemoPass123');
  await page.click('button[type="submit"], button:has-text("登录")');
  await page.waitForURL('**/chats**', { timeout: 15000 });
  await expect(page.locator('text=Bob 演示')).toBeVisible();
});
