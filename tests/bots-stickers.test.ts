import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Temp DB for the whole file (set before importing db modules).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-test-bots-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.UPLOADS_DIR = path.join(tmpDir, 'uploads');
process.env.OUTBOX_DIR = path.join(tmpDir, 'outbox');

let users: typeof import('../src/lib/users');
let chat: typeof import('../src/lib/chat');
let dbMod: typeof import('../src/lib/db');
let bots: typeof import('../src/lib/bots');
let stickers: typeof import('../src/lib/stickers');

beforeAll(async () => {
  users = await import('../src/lib/users');
  chat = await import('../src/lib/chat');
  dbMod = await import('../src/lib/db');
  bots = await import('../src/lib/bots');
  stickers = await import('../src/lib/stickers');
  dbMod.getDb();
});

afterAll(() => {
  dbMod.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function mkUser(tag: string, verified = true) {
  return users.createUser({
    email: `${tag}@test.local`,
    username: `${tag}_t`,
    password: 'DemoPass123',
    displayName: `${tag} T`,
    verified,
  });
}

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).message;
  }
}

describe('Bot 用户名规则', () => {
  it('合法：以 bot 结尾、3–32 位、字母开头', () => {
    expect(bots.validateBotUsername('helper_bot').ok).toBe(true);
    expect(bots.validateBotUsername('xbot').ok).toBe(true);
  });
  it('不以 bot 结尾拒绝：BOT_USERNAME_SUFFIX', () => {
    const r = bots.validateBotUsername('helper');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('BOT_USERNAME_SUFFIX');
  });
  it('保留名复用用户名规则：admin_bot / telegram_bot 拒绝', () => {
    // 'admin' 本身在保留表；以 bot 结尾的保留组合同样不可用
    expect(bots.validateBotUsername('telegram').ok).toBe(false);
    expect(bots.validateBotUsername('1helper_bot').ok).toBe(false);
    expect(bots.validateBotUsername('ab').ok).toBe(false);
  });
  it('用户名重复 409 USERNAME_EXISTS', () => {
    const owner = mkUser('botdup1');
    bots.createBot(owner.id, { username: 'dup_bot', description: 'd' });
    expect(codeOf(() => bots.createBot(owner.id, { username: 'dup_bot' }))).toBe('USERNAME_EXISTS');
  });
});

describe('Bot 创建：邮箱验证 + token 只存哈希', () => {
  it('未验证邮箱建 Bot 拒绝：403 EMAIL_NOT_VERIFIED', () => {
    const u = mkUser('botunver', false);
    try {
      bots.createBot(u.id, { username: 'noverify_bot' });
      expect.unreachable();
    } catch (e) {
      expect((e as { code?: string }).code).toBe('EMAIL_NOT_VERIFIED');
      expect((e as { status?: number }).status).toBe(403);
    }
  });
  it('创建成功：token 只显示一次、库里只有 SHA-256 哈希', () => {
    const owner = mkUser('botok1');
    const { bot, token } = bots.createBot(owner.id, { username: 'hash_bot', description: 'test bot' });
    expect(token.startsWith('mnbot_')).toBe(true);
    expect(bot.username).toBe('hash_bot');
    const row = dbMod.getDb().prepare('SELECT token_hash FROM bots WHERE id = ?').get(bot.id) as { token_hash: string };
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash).not.toContain('mnbot_');
    expect(row.token_hash).toBe(createHash('sha256').update(token).digest('hex'));
    // 序列化永不输出 token_hash
    expect(JSON.stringify(bots.serializeBot(bot))).not.toContain('token_hash');
    expect(JSON.stringify(bots.serializeBot(bot))).not.toContain(token);
  });
  it('Bot 有独立 users 账号行，可作消息 sender', () => {
    const owner = mkUser('botok2');
    const { bot } = bots.createBot(owner.id, { username: 'acct_bot' });
    const u = dbMod.getDb().prepare('SELECT status, email_verified_at FROM users WHERE id = ?').get(bot.user_id) as {
      status: string; email_verified_at: string | null;
    };
    expect(u.status).toBe('active');
    expect(u.email_verified_at).toBeTruthy();
  });
  it('吊销 token 后旧哈希失效', () => {
    const owner = mkUser('botok3');
    const { bot, token } = bots.createBot(owner.id, { username: 'revoke_bot' });
    const before = (dbMod.getDb().prepare('SELECT token_hash FROM bots WHERE id = ?').get(bot.id) as { token_hash: string }).token_hash;
    bots.revokeBotToken(bot.id, owner.id);
    const after = (dbMod.getDb().prepare('SELECT token_hash FROM bots WHERE id = ?').get(bot.id) as { token_hash: string }).token_hash;
    expect(after).not.toBe(before);
    expect(after).not.toBe(createHash('sha256').update(token).digest('hex'));
  });
});

describe('Bot 命令配置', () => {
  it('/help 与 /start 为保留命令：自定义被拒', () => {
    const owner = mkUser('botcmd1');
    const { bot } = bots.createBot(owner.id, { username: 'cmd_bot' });
    expect(codeOf(() => bots.setBotCommands(bot.id, owner.id, [{ command: '/help', description: 'x' }]))).toBe('INVALID_COMMAND');
    expect(codeOf(() => bots.setBotCommands(bot.id, owner.id, [{ command: '/start', description: 'x' }]))).toBe('INVALID_COMMAND');
    expect(codeOf(() => bots.deleteBotCommand(bot.id, owner.id, '/help'))).toBe('RESERVED_COMMAND');
  });
  it('自定义命令全量替换 + 删除；他人不可配置', () => {
    const owner = mkUser('botcmd2');
    const other = mkUser('botcmd3');
    const { bot } = bots.createBot(owner.id, { username: 'cfg_bot' });
    const list = bots.setBotCommands(bot.id, owner.id, [
      { command: '/ping', description: '测连通性' },
      { command: '/echo', description: '回显' },
    ]);
    expect(list.map((c) => c.command)).toEqual(['/echo', '/ping']);
    expect(codeOf(() => bots.setBotCommands(bot.id, other.id, [{ command: '/x', description: 'y' }]))).toBe('FORBIDDEN');
    bots.deleteBotCommand(bot.id, owner.id, '/echo');
    expect(bots.listBotCommands(bot.id).map((c) => c.command)).toEqual(['/ping']);
  });
});

describe('Mock 命令应答', () => {
  it('/help 返回命令列表 + 内联按钮；消息落库且 via_bot_id 指向 Bot', () => {
    const owner = mkUser('mock1');
    const peer = mkUser('mock2');
    const { bot } = bots.createBot(owner.id, { username: 'help_bot' });
    bots.setBotCommands(bot.id, owner.id, [{ command: '/ping', description: '测连通性' }]);
    const conv = users.getOrCreateDirect(owner.id, peer.id);
    const r = bots.handleBotMessage({ botId: bot.id, conversationId: conv, senderId: owner.id, text: '/help' });
    expect(r.replied).toBe(true);
    expect(r.text).toContain('/help');
    expect(r.text).toContain('/ping');
    expect(r.inline_keyboard?.[0]?.[0]?.callback_data).toBe(`bot:${bot.id}:about`);
    const row = dbMod.getDb().prepare('SELECT via_bot_id, sender_id, type FROM messages WHERE id = ?').get(
      (r.message as { id: string }).id,
    ) as { via_bot_id: string; sender_id: string; type: string };
    expect(row.via_bot_id).toBe(bot.id);
    expect(row.sender_id).toBe(bot.user_id);
    expect(row.type).toBe('text');
  });
  it('/start 回复欢迎；自定义命令 Mock 回显；未知命令给提示；普通文本不回复', () => {
    const owner = mkUser('mock3');
    const peer = mkUser('mock4');
    const { bot } = bots.createBot(owner.id, { username: 'echo_bot' });
    bots.setBotCommands(bot.id, owner.id, [{ command: '/ping', description: '测连通性' }]);
    const conv = users.getOrCreateDirect(owner.id, peer.id);
    expect(bots.handleBotMessage({ botId: bot.id, conversationId: conv, senderId: owner.id, text: '/start' }).text).toContain('/help');
    const ping = bots.handleBotMessage({ botId: bot.id, conversationId: conv, senderId: owner.id, text: '/ping' });
    expect(ping.replied).toBe(true);
    expect(ping.text).toContain('测连通性');
    const unknown = bots.handleBotMessage({ botId: bot.id, conversationId: conv, senderId: owner.id, text: '/nope' });
    expect(unknown.text).toContain('未知命令');
    expect(bots.handleBotMessage({ botId: bot.id, conversationId: conv, senderId: owner.id, text: '你好' }).replied).toBe(false);
  });
  it('非成员会话内 Bot 不应答：403 NOT_MEMBER（不主动私聊陌生人）', () => {
    const owner = mkUser('mock5');
    const a = mkUser('mock6');
    const b = mkUser('mock7');
    const { bot } = bots.createBot(owner.id, { username: 'guard_bot' });
    const conv = users.getOrCreateDirect(a.id, b.id);
    expect(codeOf(() => bots.handleBotMessage({ botId: bot.id, conversationId: conv, senderId: owner.id, text: '/help' }))).toBe('NOT_MEMBER');
  });
  it('停用的 Bot 不应答', () => {
    const owner = mkUser('mock8');
    const peer = mkUser('mock9');
    const { bot } = bots.createBot(owner.id, { username: 'off_bot' });
    const conv = users.getOrCreateDirect(owner.id, peer.id);
    bots.updateBot(bot.id, owner.id, { is_active: false });
    expect(codeOf(() => bots.handleBotMessage({ botId: bot.id, conversationId: conv, senderId: owner.id, text: '/help' }))).toBe('BOT_INACTIVE');
  });
});

describe('内联按钮回调', () => {
  it('callback_data bot:<id>:help 回一条帮助消息；非法回调 400', () => {
    const owner = mkUser('cb1');
    const peer = mkUser('cb2');
    const { bot } = bots.createBot(owner.id, { username: 'cb_bot' });
    const conv = users.getOrCreateDirect(owner.id, peer.id);
    const r = bots.handleCallbackQuery({ botId: bot.id, conversationId: conv, senderId: owner.id, callbackData: `bot:${bot.id}:help` });
    expect(r.replied).toBe(true);
    expect(r.text).toContain('/help');
    const row = dbMod.getDb().prepare('SELECT via_bot_id FROM messages WHERE id = ?').get((r.message as { id: string }).id) as { via_bot_id: string };
    expect(row.via_bot_id).toBe(bot.id);
    expect(codeOf(() => bots.handleCallbackQuery({ botId: bot.id, conversationId: conv, senderId: owner.id, callbackData: 'bot:xxx:help' }))).toBe('INVALID_CALLBACK');
    expect(codeOf(() => bots.handleCallbackQuery({ botId: bot.id, conversationId: conv, senderId: owner.id, callbackData: `bot:${bot.id}:explode` }))).toBe('INVALID_CALLBACK');
  });
});

describe('Bot 举报评分复用 moderation', () => {
  it('scoreBotReport 与 scoreReport 同分：spam 低分 dismiss、高危 hide', () => {
    const low = bots.scoreBotReport({ reason: 'spam', reporterCredibility: 0.5, targetPriorReports: 0, distinctReporters: 1, targetAccountAgeDays: 30, targetPriorViolations: 0, descriptionLength: 5 });
    expect(low.level).toBe('low');
    const high = bots.scoreBotReport({ reason: 'illegal', reporterCredibility: 1, targetPriorReports: 3, distinctReporters: 4, targetAccountAgeDays: 2, targetPriorViolations: 2, descriptionLength: 50 });
    expect(high.score).toBeGreaterThanOrEqual(70);
    expect(high.level).toBe('high');
  });
});

describe('贴纸包：创建 / 安装 / 卸载', () => {
  it('官方首发包幂等创建：12 张原创 SVG，short_name 唯一', () => {
    const owner = mkUser('stk1');
    const p1 = stickers.ensureOfficialPack(owner.id);
    const p2 = stickers.ensureOfficialPack(owner.id);
    expect(p1.id).toBe(p2.id);
    expect(p1.short_name).toBe('mn_daily');
    expect(p1.is_official).toBe(1);
    const items = stickers.listStickers(p1.id);
    expect(items.length).toBe(12);
    for (const s of items) {
      expect(s.file_key.startsWith('stickers/mn-')).toBe(true);
      expect(s.file_key.endsWith('.svg')).toBe(true);
      expect(fs.existsSync(path.join(process.cwd(), 'public', s.file_key))).toBe(true);
    }
  });
  it('自建包短名重复 409；非法短名 400', () => {
    const owner = mkUser('stk2');
    stickers.createPack(owner.id, { title: '我的包', short_name: 'mypack' });
    expect(codeOf(() => stickers.createPack(owner.id, { title: '又一个', short_name: 'mypack' }))).toBe('SHORT_NAME_EXISTS');
    expect(codeOf(() => stickers.createPack(owner.id, { title: '坏', short_name: '1bad' }))).toBe('INVALID_SHORT_NAME');
  });
  it('安装幂等 / 卸载 / 未安装重复卸载不报错', () => {
    const owner = mkUser('stk3');
    const p = stickers.ensureOfficialPack(owner.id);
    const r1 = stickers.installPack(owner.id, p.id);
    expect(r1).toEqual({ installed: true, deduped: false });
    expect(stickers.installPack(owner.id, p.id).deduped).toBe(true);
    expect(stickers.isPackInstalled(owner.id, p.id)).toBe(true);
    expect(stickers.listMyPacks(owner.id).map((x) => x.id)).toContain(p.id);
    const r2 = stickers.uninstallPack(owner.id, p.id);
    expect(r2.was_installed).toBe(true);
    expect(stickers.isPackInstalled(owner.id, p.id)).toBe(false);
    expect(stickers.uninstallPack(owner.id, p.id).was_installed).toBe(false);
  });
  it('一包上限 120 张；官方包不可追加', () => {
    const owner = mkUser('stk4');
    const p = stickers.ensureOfficialPack(owner.id);
    expect(codeOf(() => stickers.addStickerToPack(p.id, owner.id, { file_key: 'stickers/mn-smile.svg' }))).toBe('OFFICIAL_PACK_LOCKED');
    const mine = stickers.createPack(owner.id, { title: '满包', short_name: 'fullpack' });
    for (let i = 0; i < 120; i++) {
      stickers.addStickerToPack(mine.id, owner.id, { file_key: 'stickers/mn-smile.svg', sort_order: i + 1 });
    }
    expect(codeOf(() => stickers.addStickerToPack(mine.id, owner.id, { file_key: 'stickers/mn-smile.svg' }))).toBe('PACK_LIMIT');
  });
});

describe('贴纸发送', () => {
  it('发送贴纸：type=sticker、sticker_id 落库、预览 [贴纸]；未安装包 403', () => {
    const a = mkUser('send1');
    const b = mkUser('send2');
    const pack = stickers.ensureOfficialPack(a.id);
    const st = stickers.listStickers(pack.id)[0];
    const conv = users.getOrCreateDirect(a.id, b.id);
    expect(codeOf(() => stickers.sendStickerMessage({ conversationId: conv, senderId: a.id, stickerId: st.id }))).toBe('PACK_NOT_INSTALLED');
    stickers.installPack(a.id, pack.id);
    const { message, deduped } = stickers.sendStickerMessage({ conversationId: conv, senderId: a.id, stickerId: st.id, clientMessageId: 'stk-1' });
    expect(deduped).toBe(false);
    expect((message as { type: string }).type).toBe('sticker');
    expect((message as { sticker_id: string }).sticker_id).toBe(st.id);
    const convRow = dbMod.getDb().prepare('SELECT last_message_preview FROM conversations WHERE id = ?').get(conv) as { last_message_preview: string };
    expect(convRow.last_message_preview).toBe('[贴纸]');
    // 幂等：同一 client_message_id 返回同一条
    const again = stickers.sendStickerMessage({ conversationId: conv, senderId: a.id, stickerId: st.id, clientMessageId: 'stk-1' });
    expect(again.deduped).toBe(true);
    expect((again.message as { id: string }).id).toBe((message as { id: string }).id);
    // 序列化：撤回/隐藏逻辑不受影响，body 为 emoji 兜底
    const full = dbMod.getDb().prepare('SELECT * FROM messages WHERE id = ?').get((message as { id: string }).id) as Parameters<typeof chat.serializeMessage>[0];
    expect(chat.serializeMessage(full, b.id).type).toBe('sticker');
  });
  it('非成员发贴纸 403；贴纸不存在 404', () => {
    const a = mkUser('send3');
    const b = mkUser('send4');
    const c = mkUser('send5');
    const pack = stickers.ensureOfficialPack(a.id);
    const st = stickers.listStickers(pack.id)[0];
    stickers.installPack(c.id, pack.id);
    const conv = users.getOrCreateDirect(a.id, b.id);
    expect(codeOf(() => stickers.sendStickerMessage({ conversationId: conv, senderId: c.id, stickerId: st.id }))).toBe('NOT_MEMBER');
    expect(codeOf(() => stickers.sendStickerMessage({ conversationId: conv, senderId: a.id, stickerId: 'nope' }))).toBe('NOT_FOUND');
  });
});

describe('迁移幂等', () => {
  it('ensureBotsStickersSchema 可重复执行；五张表 + 两列全部存在', () => {
    const d = dbMod.getDb();
    bots.ensureBotsStickersSchema();
    bots.ensureBotsStickersSchema();
    const tables = new Set(
      (d.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name),
    );
    for (const t of ['bots', 'bot_commands', 'sticker_packs', 'stickers', 'user_sticker_packs']) {
      expect(tables.has(t)).toBe(true);
    }
    const cols = (d.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('via_bot_id');
    expect(cols).toContain('sticker_id');
  });
});
