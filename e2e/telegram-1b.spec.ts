import { test, expect } from '@playwright/test';

// Phase 1B Telegram 化 UI 截图与断言（U-01–U-18）。
// 截图文件名均带 -1b 后缀，不覆盖 Phase 1A 旧图。
// 桌面测试只在 desktop 项目跑，移动测试只在 mobile 项目跑。

const shot = (name: string) => `e2e/screenshots/${name}.png`;
const isDesktopProject = (projectName: string) => projectName === 'desktop';

test.beforeEach(async ({ page }) => {
  // 会话由 globalSetup 的 storageState 提供（登录限流 10 次/10 分钟，见 global.setup.ts）；
  // UI 登录另有 e2e/login.spec.ts 单独覆盖。
  await page.goto('/chats');
  await page.waitForURL('**/chats**', { timeout: 15000 });
});

test('1B 桌面：文件夹 Tabs + 已归档 + 新建按钮可见', async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  await expect(page.locator('text=全部').first()).toBeVisible();
  await expect(page.locator('button:has-text("个人")')).toBeVisible();
  await expect(page.locator('button:has-text("群组")')).toBeVisible();
  await expect(page.locator('button:has-text("频道")')).toBeVisible();
  await expect(page.locator('button:has-text("未读")')).toBeVisible();
  await expect(page.locator('text=已归档')).toBeVisible();
  await expect(page.locator('button[aria-label="新建"]')).toBeVisible();
  await expect(page.locator('text=Bob 演示')).toBeVisible();
});

test('1B 桌面截图：浅色会话列表', async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  await page.evaluate(() => localStorage.setItem('mn-theme', 'light'));
  await page.goto('/chats');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: shot('chat-list-light-1b'), fullPage: false });
  await expect(page.locator('text=Bob 演示')).toBeVisible();
});

test('1B 桌面截图：浅色聊天窗口（头栏+日期 pill+气泡）', async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  await page.evaluate(() => localStorage.setItem('mn-theme', 'light'));
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForTimeout(1500);
  // 头栏固定可见（U-06 回归：移动端 header 缺失的根因是整页滚动，已改容器滚动）。
  await expect(page.locator('header', { hasText: 'Bob 演示' })).toBeVisible();
  await expect(page.locator('text=今天')).toBeVisible();
  await expect(page.locator('textarea')).toBeVisible();
  await page.screenshot({ path: shot('chat-light-desktop-1b'), fullPage: false });
});

test('1B 桌面截图：深色聊天窗口', async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  await page.evaluate(() => localStorage.setItem('mn-theme', 'dark'));
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForTimeout(1500);
  await expect(page.locator('header', { hasText: 'Bob 演示' })).toBeVisible();
  await page.screenshot({ path: shot('chat-dark-desktop-1b'), fullPage: false });
});

test('1B 桌面：归档会话移出主列表，已归档入口可查看与恢复', async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  // 归档接口是 toggle：先用 API 把 Bob 置为未归档，保证用例与之前运行次数无关
  //（上轮失败会把 Bob 留在已归档状态，否则本次 UI 点击会变成“取消归档”）。
  const convsRes = await page.request.get('/api/conversations');
  const convs = (await convsRes.json()).conversations as { id: string; peer: { display_name: string } | null }[];
  const bobId = convs.find((c) => c.peer?.display_name === 'Bob 演示')!.id;
  const r1 = await page.request.post(`/api/conversations/${bobId}/archive`);
  if ((await r1.json()).is_archived) {
    await page.request.post(`/api/conversations/${bobId}/archive`);
  }
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.click('button[aria-label="更多操作"]');
  await page.locator('header').locator('button:has-text("归档会话")').click();
  await page.waitForURL('**/chats', { timeout: 10000 });
  // 先等列表加载完成（Charlie 仍在主列表），再断言 Bob 已移出，避免空列表误判。
  await expect(page.locator('text=Charlie 演示')).toBeVisible();
  await expect(page.locator('text=Bob 演示')).toHaveCount(0);
  // 已归档入口查看
  await page.locator('button:has-text("已归档")').first().click();
  await expect(page.locator('text=Bob 演示')).toBeVisible();
  // 取消归档恢复
  await page.locator('button[aria-label="会话操作"]').first().click();
  await page.locator('button:has-text("取消归档")').click();
  await page.waitForTimeout(800);
  await page.locator('button:has-text("已归档")').first().click();
  // 成功提示“已取消归档「Bob 演示」”也含该文本，用链接角色定位列表项，避免歧义。
  await expect(page.getByRole('link', { name: 'Bob 演示' }).first()).toBeVisible();
});

test('1B 桌面：文件夹 Tab 只显示该 folder 的会话', async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  // 用 API 建文件夹、把 Bob 移入，用完删除（不污染后续截图）。
  const created = await page.request.post('/api/folders', { data: { name: 'E2E 文件夹' } });
  expect(created.ok()).toBeTruthy();
  const folderId = (await created.json()).folder.id as string;
  const convsRes = await page.request.get('/api/conversations');
  const convs = (await convsRes.json()).conversations as { id: string; peer: { display_name: string } | null }[];
  const bobId = convs.find((c) => c.peer?.display_name === 'Bob 演示')!.id;
  const moved = await page.request.put('/api/folders', { data: { folder_id: folderId, conversation_ids: [bobId] } });
  expect(moved.ok()).toBeTruthy();
  try {
    await page.goto('/chats');
    await page.click('button:has-text("E2E 文件夹")', { timeout: 10000 });
    await expect(page.locator('text=Bob 演示')).toBeVisible();
    await expect(page.locator('text=Charlie 演示')).toHaveCount(0);
  } finally {
    await page.request.delete(`/api/folders?id=${folderId}`);
  }
});

test('1B 桌面：贴纸/Emoji 面板与发送箭头切换', async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.click('button[title="表情与贴纸"]');
  await page.click('button:has-text("贴纸")');
  // T2 修正（2026-11-13）：“占位贴纸包”是 Phase 1B 旧文案，面板现显示
  // 真实包名「日常小贴」（EmojiPanel.tsx：官方包标题 + 管理列表）。
  await expect(page.locator('text=日常小贴').first()).toBeVisible();
  await page.click('button:has-text("Emoji")');
  await page.locator('button[aria-label="插入表情 😀"]').click();
  await expect(page.locator('textarea')).toHaveValue('😀');
  // 有文字时显示发送箭头，空输入时显示话筒。
  await expect(page.locator('button[aria-label="发送"]')).toBeVisible();
  await page.fill('textarea', '');
  await expect(page.locator('button[aria-label="语音消息"]')).toBeVisible();
});

test('1B 桌面：新建频道页与全局搜索页', async ({ page }) => {
  test.skip(!isDesktopProject(test.info().project.name), '仅桌面项目');
  await page.goto('/chats/channels/new');
  await expect(page.locator('text=新建频道')).toBeVisible();
  await expect(page.locator('text=频道后端接口尚未就绪')).toBeVisible();
  await page.goto('/chats/search?q=Bob');
  await expect(page.locator('h1:has-text("全局搜索")')).toBeVisible();
  await expect(page.locator('main h2:has-text("聊天")')).toBeVisible();
  await expect(page.locator('main h2:has-text("消息")')).toBeVisible();
  await expect(page.locator('main h2:has-text("联系人")')).toBeVisible();
  await page.goto('/contacts');
  await expect(page.locator('text=我的二维码名片')).toBeVisible();
  await page.goto('/settings');
  await expect(page.locator('text=聊天设置')).toBeVisible();
  await expect(page.locator('text=数据与存储')).toBeVisible();
  await expect(page.locator('text=传输加密，端到端加密建设中').first()).toBeVisible();
});

test('1B 移动截图：浅色会话列表（抽屉导航+底部仅消息）', async ({ page }) => {
  test.skip(isDesktopProject(test.info().project.name), '仅移动项目');
  await page.evaluate(() => localStorage.setItem('mn-theme', 'light'));
  await page.goto('/chats');
  await page.waitForTimeout(1500);
  await expect(page.locator('nav[aria-label="底部导航"]')).toContainText('消息');
  await expect(page.locator('nav[aria-label="底部导航"]')).not.toContainText('好友');
  // 抽屉导航包含全部入口。
  await page.click('button[aria-label="打开导航抽屉"]');
  await expect(page.locator('text=联系人').first()).toBeVisible();
  await expect(page.locator('text=举报审核').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.click('button[aria-label="关闭导航"]');
  await page.screenshot({ path: shot('chat-list-light-mobile-1b'), fullPage: false });
});

test('1B 移动截图：浅色聊天窗口（头栏可见）', async ({ page }) => {
  test.skip(isDesktopProject(test.info().project.name), '仅移动项目');
  await page.evaluate(() => localStorage.setItem('mn-theme', 'light'));
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForTimeout(1500);
  await expect(page.locator('header', { hasText: 'Bob 演示' })).toBeVisible();
  await expect(page.locator('textarea')).toBeVisible();
  await page.screenshot({ path: shot('chat-light-mobile-1b'), fullPage: false });
});

test('1B 移动截图：深色聊天窗口', async ({ page }) => {
  test.skip(isDesktopProject(test.info().project.name), '仅移动项目');
  await page.evaluate(() => localStorage.setItem('mn-theme', 'dark'));
  await page.goto('/chats');
  await page.click('text=Bob 演示', { timeout: 10000 });
  await page.waitForTimeout(1500);
  await expect(page.locator('header', { hasText: 'Bob 演示' })).toBeVisible();
  await page.screenshot({ path: shot('chat-dark-mobile-1b'), fullPage: false });
});
