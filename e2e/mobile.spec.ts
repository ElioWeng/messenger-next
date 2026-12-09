import { test, expect } from '@playwright/test';

// Mobile screenshots of the chat window (light + dark).
const shot = (name: string) => `e2e/screenshots/${name}.png`;

test.beforeEach(async ({ page }) => {
  // 会话由 globalSetup 的 storageState 提供（登录限流 10 次/10 分钟，见 global.setup.ts）。
  await page.goto('/chats');
  await page.waitForURL('**/chats**', { timeout: 15000 });
});

test('截图：浅色移动聊天窗口', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('mn-theme', 'light'));
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: shot('chat-light-mobile'), fullPage: false });
  await expect(page.locator('textarea')).toBeVisible();
});

test('截图：深色移动聊天窗口', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('mn-theme', 'dark'));
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: shot('chat-dark-mobile'), fullPage: false });
  await expect(page.locator('textarea')).toBeVisible();
});

test('移动端：底部 Tab 只留消息，抽屉导航含好友入口（U-02）', async ({ page }) => {
  const bottomNav = page.locator('nav[aria-label="底部导航"]');
  await expect(bottomNav.locator('text=消息')).toBeVisible();
  await expect(bottomNav).not.toContainText('好友');
  await page.click('button[aria-label="打开导航抽屉"]');
  // 抽屉入口叫“联系人”（不是“好友”）；链接点击即关闭抽屉并导航，
  // 元素会随抽屉卸载而脱离 DOM，用 dispatchEvent 直发点击避免重试超时。
  const contactsLink = page.getByRole('link', { name: '联系人' });
  await expect(contactsLink).toBeVisible();
  await contactsLink.dispatchEvent('click');
  await page.waitForURL('**/contacts**', { timeout: 10000 });
  await expect(page.locator('text=我的好友')).toBeVisible();
});
