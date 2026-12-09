import { test, expect, type Page } from '@playwright/test';

// E2E: Bot（Mock）+ 贴纸基础（Phase 2）
// 会话由 globalSetup 的 storageState 提供（Alice，alice@demo.local）。
// 贴纸行为（以产品实际行为为准，2026-11-13 修正 T1）：
//   - 贴纸消息在聊天窗口渲染为 <img src="/stickers/...">（见
//     ChatWindow.tsx renderBody），不是 emoji 文本；
//   - 面板点贴纸是“发送贴纸消息”（EmojiPanel onSendSticker），不是
//     往输入框插入 emoji；断言按此行为写。

async function bobConversationId(page: Page): Promise<string> {
  const res = await page.request.get('/api/conversations');
  expect(res.ok()).toBeTruthy();
  const data = (await res.json()) as {
    conversations: { id: string; peer?: { display_name?: string } | null; title?: string | null }[];
  };
  const conv = data.conversations.find(
    (c) => c.peer?.display_name?.includes('Bob') || c.title?.includes('Bob'),
  );
  expect(conv, '未找到与 Bob 的会话').toBeTruthy();
  return conv!.id;
}

test('建 Bot → 发 /help → 收到 Mock 回复（写入会话并在聊天窗口可见）', async ({ page }) => {
  const username = `e2e${Date.now() % 100000}bot`;
  const created = await page.request.post('/api/bots', {
    data: { username, description: 'E2E 测试 Bot' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { bot, token } = (await created.json()) as { bot: { id: string }; token: string };
  expect(typeof token).toBe('string');
  expect(token.startsWith('mnbot_')).toBe(true);

  const convId = await bobConversationId(page);
  const reply = await page.request.post(`/api/bots/${bot.id}/webhook`, {
    data: { conversation_id: convId, text: '/help' },
  });
  expect(reply.status(), await reply.text()).toBe(200);
  const body = (await reply.json()) as { replied: boolean; text: string | null; mock: boolean };
  expect(body.mock).toBe(true);
  expect(body.replied).toBe(true);
  expect(body.text).toContain('/help');

  await page.goto(`/chats/${convId}`);
  await expect(page.locator('text=可用命令').first()).toBeVisible({ timeout: 10000 });
});

test('打开贴纸面板 → 安装官方包 → 发送贴纸 → 消息显示', async ({ page }) => {
  const packsRes = await page.request.get('/api/stickers/packs');
  expect(packsRes.ok()).toBeTruthy();
  const packs = (await packsRes.json()) as {
    packs: { id: string; short_name: string; installed: boolean; stickers: { id: string; emoji: string | null }[] }[];
  };
  const official = packs.packs.find((p) => p.short_name === 'mn_daily');
  expect(official, '官方首发包 mn_daily 不存在').toBeTruthy();
  expect(official!.stickers.length).toBeGreaterThanOrEqual(8);
  const sticker = official!.stickers[0];

  if (!official!.installed) {
    const inst = await page.request.post(`/api/stickers/packs/${official!.id}/install`);
    expect(inst.status(), await inst.text()).toBe(200);
  }

  const convId = await bobConversationId(page);
  const sent = await page.request.post('/api/stickers/send', {
    data: { conversation_id: convId, sticker_id: sticker.id, client_message_id: `e2e-stk-${Date.now()}` },
  });
  expect(sent.status(), await sent.text()).toBe(201);
  const sentBody = (await sent.json()) as { message: { type: string; sticker_id: string } };
  expect(sentBody.message.type).toBe('sticker');
  expect(sentBody.message.sticker_id).toBe(sticker.id);

  // 贴纸消息在聊天窗口渲染为图片（<img src="/stickers/...">），不是 emoji 文本。
  await page.goto(`/chats/${convId}`);
  await expect(page.locator('ul li img[src*="/stickers/"]').first()).toBeVisible({ timeout: 10000 });
});

test('贴纸面板：安装/卸载切换 + 点贴纸发送贴纸消息', async ({ page }) => {
  const convId = await bobConversationId(page);
  await page.goto(`/chats/${convId}`);
  await page.click('button[title="表情与贴纸"]', { timeout: 10000 });
  await page.click('button:has-text("贴纸")', { timeout: 10000 });
  await expect(page.locator('text=日常小贴').first()).toBeVisible({ timeout: 10000 });

  // 若已安装则先卸载，再走“安装”路径，保证断言确定。
  const uninstallBtn = page.locator('button:has-text("卸载")').first();
  if (await uninstallBtn.isVisible().catch(() => false)) {
    await uninstallBtn.click();
    await expect(page.locator('button:has-text("安装")').first()).toBeVisible({ timeout: 10000 });
  }
  await page.locator('button:has-text("安装")').first().click();
  await expect(page.locator('button:has-text("卸载")').first()).toBeVisible({ timeout: 10000 });

  // 点第一张贴纸：行为是发送贴纸消息（不是往输入框插入 emoji）——
  // 消息列表里多一张贴纸图，输入框保持为空。
  const before = await page.locator('ul li img[src*="/stickers/"]').count();
  await page.locator('button[aria-label^="发送贴纸"]').first().click({ timeout: 10000 });
  await expect(page.locator('ul li img[src*="/stickers/"]').nth(before)).toBeVisible({ timeout: 10000 });
  await expect(page.locator('textarea')).toHaveValue('');

  // 清理：卸载恢复（不影响演示种子数据）。发送贴纸后 EmojiPanel 已自动
  // 关闭（ChatWindow.sendSticker 调 setShowEmoji(false)），需重新打开面板。
  await page.click('button[title="表情与贴纸"]', { timeout: 10000 });
  await page.click('button:has-text("贴纸")', { timeout: 10000 });
  await page.locator('button:has-text("卸载")').first().click();
  await expect(page.locator('button:has-text("安装")').first()).toBeVisible({ timeout: 10000 });
});
