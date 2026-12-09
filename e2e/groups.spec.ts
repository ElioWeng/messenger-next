import { test, expect } from '@playwright/test';

// Phase 2 群聊 E2E（基础群聊，≤200 人）。
// 会话由 globalSetup 的 storageState 提供（Alice 登录态，复用；不再每测一登）。
// 注意：本文件尚未实际跑过（按 Phase 2 分工，群聊开发员不跑全量 Playwright、
// 不抢 .next 与 3000 端口；见 GROUPS_REPORT.md 测试分类）。
// 另需协调员把 groups.spec.ts 加进 playwright.config.ts desktop 项目的
// testMatch（当前只含 chat/telegram-1b/login），否则本文件不会被选中执行。
// 用例在演示库上建群（与 Phase 1B 的 E2E 测试消息保留做法一致）；
// Alice/Bob/Charlie 演示种子账号本身不动。

test.describe('Phase 2 群聊', () => {
  test('新建群：表单创建成功，跳转到群会话页', async ({ page }) => {
    const name = `E2E群 ${Date.now()}`;
    await page.goto('/chats/groups/new');
    await expect(page.locator('h1:has-text("新建群组")')).toBeVisible();
    await page.locator('input[placeholder*="周末爬山"]').fill(name);
    await page.locator('button:has-text("创建群组")').click();
    await page.waitForURL('**/chats/**', { timeout: 15000 });
    // 群会话头栏应显示群名（复用现有聊天窗口，不由群聊开发员改 ChatWindow）
    await expect(page.locator('header', { hasText: name })).toBeVisible();
  });

  test('邀请：生成邀请码后凭码入群（已成员返回 deduped），错码 404', async ({ page }) => {
    const res = await page.request.post('/api/groups', {
      data: { title: `邀请E2E ${Date.now()}` },
    });
    expect(res.status()).toBe(201);
    const { group } = await res.json();
    const inv = await page.request.post(`/api/groups/${group.id}/invite`);
    expect(inv.status()).toBe(201);
    const { invite_code } = await inv.json();
    expect(invite_code.startsWith('g-')).toBe(true);
    // Alice 已是群主，凭码再入应为 200 deduped
    const join = await page.request.get(`/api/groups/${group.id}/join?code=${invite_code}`);
    expect(join.status()).toBe(200);
    expect((await join.json()).deduped).toBe(true);
    // 错码 404 INVALID_INVITE
    const bad = await page.request.get(`/api/groups/${group.id}/join?code=g-不存在的码`);
    expect(bad.status()).toBe(404);
    expect((await bad.json()).code).toBe('INVALID_INVITE');
  });

  test('群消息：发群消息后在群聊页可见（复用现有消息接口）', async ({ page }) => {
    const res = await page.request.post('/api/groups', {
      data: { title: `消息E2E ${Date.now()}` },
    });
    expect(res.status()).toBe(201);
    const { group } = await res.json();
    const body = `群消息 ${Date.now()}`;
    const sent = await page.request.post(`/api/conversations/${group.conversation_id}/messages`, {
      data: { client_message_id: `e2e-grp-${Date.now()}`, type: 'text', body },
    });
    expect(sent.status()).toBe(201);
    await page.goto(`/chats/${group.conversation_id}`);
    await expect(page.locator(`text=${body}`)).toBeVisible({ timeout: 10000 });
  });

  test('群设置：慢速模式与入群审批占位字段可保存并回显', async ({ page }) => {
    const res = await page.request.post('/api/groups', {
      data: { title: `设置E2E ${Date.now()}` },
    });
    expect(res.status()).toBe(201);
    const { group } = await res.json();
    const patched = await page.request.patch(`/api/groups/${group.id}`, {
      data: { slow_mode_seconds: 30, join_approval: true },
    });
    expect(patched.status()).toBe(200);
    const got = await page.request.get(`/api/groups/${group.id}`);
    const detail = (await got.json()).group;
    expect(detail.slow_mode_seconds).toBe(30);
    expect(detail.join_approval).toBe(true);
    expect(detail.slow_mode_enforced).toBe(false);
  });
});
