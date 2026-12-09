// Phase 2 service layer: Bots (Mock) — 本平台自己的 Bot 体系。
// 不是 Telegram Bot，不调用 Telegram 官方 API，不拉取 Telegram 内容。
// 接口风格参考 Bot API（命令、内联按钮、Webhook/轮询），但全部本地 Mock：
//   - Bot 是挂在会话里的特殊用户：bots.user_id 指向 users 表的一行
//     （Bot 自身账号行），消息 sender_id 就是该行，via_bot_id 标记来源。
//   - token 只显示一次、只存 SHA-256 哈希（与会话令牌同等安全要求）。
//   - Mock 命令应答：本地回显 / 帮助，不接真实公网 Webhook；真实
//     Webhook 需公网可达地址，是部署阶段事项，不在 Phase 2 范围内。
//   - Bot 不得主动私聊陌生人：Bot 只在“请求者已是成员”的会话内应答，
//     本层不提供向任意用户主动发消息的函数；Bot 消息同样可被举报，
//     举报评分复用 src/lib/moderation.ts 的 scoreReport（见
//     scoreBotReport），reports.target_type='bot' 已在 Phase 1B 入库。
//
// Schema：本文件自带幂等建表 ensureBotsStickersSchema()（bots /
// bot_commands / sticker_packs / stickers / user_sticker_packs 五张表
// + messages.via_bot_id / messages.sticker_id 两列），与
// db/migrations/004_bots_stickers_*.sql 的 DDL 完全一致；每次服务调用
// 前惰性执行。正式接线是协调员在 src/lib/db.ts 的 getDb() 内加一行
// applyPhase2Migration()（见 BOTS_REPORT.md §集成说明），本文件不改 db.ts。
import { randomBytes } from 'node:crypto';
import { getDb, audit, dbPath } from './db';
import { uuidv7, nowIso, generatePublicId } from './ids';
import { sha256, hashPassword } from './auth';
import { ApiError, USERNAME_RESERVED } from './channels';
import { isMember } from './chat';
import { scoreReport, type ReportInput } from './moderation';

export { ApiError };

function fail(message: string, status = 400, code = 'BAD_REQUEST'): never {
  throw new ApiError(message, status, code);
}

// ---------------------------------------------------------------------------
// Idempotent schema (mirrors db/migrations/004_bots_stickers_sqlite.sql)
// ---------------------------------------------------------------------------
export const BOTS_STICKERS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(username) BETWEEN 3 AND 32 AND username LIKE '%bot'),
  token_hash TEXT NOT NULL,
  description TEXT CHECK (description IS NULL OR length(description) <= 500),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_commands (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  command TEXT NOT NULL CHECK (command GLOB '/[a-z0-9_]*'),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL,
  UNIQUE (bot_id, command)
);
CREATE TABLE IF NOT EXISTS sticker_packs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 64),
  short_name TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(short_name) BETWEEN 3 AND 32),
  is_official INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stickers (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  file_key TEXT NOT NULL,
  emoji TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_sticker_packs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_id TEXT NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  installed_at TEXT NOT NULL,
  UNIQUE (user_id, pack_id)
);
CREATE INDEX IF NOT EXISTS bots_owner_idx ON bots(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bots_user_idx ON bots(user_id);
CREATE INDEX IF NOT EXISTS bot_commands_bot_idx ON bot_commands(bot_id, command);
CREATE INDEX IF NOT EXISTS sticker_packs_owner_idx ON sticker_packs(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sticker_packs_short_name_idx ON sticker_packs(short_name);
CREATE INDEX IF NOT EXISTS stickers_pack_idx ON stickers(pack_id, sort_order);
CREATE INDEX IF NOT EXISTS user_sticker_packs_user_idx ON user_sticker_packs(user_id, installed_at DESC);
`;

let ensuredForPath: string | null = null;

export function ensureBotsStickersSchema(): void {
  const p = dbPath();
  if (ensuredForPath === p) return;
  const d = getDb();
  d.exec(BOTS_STICKERS_SCHEMA_SQL);
  const cols = d.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('via_bot_id'))
    d.exec('ALTER TABLE messages ADD COLUMN via_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL');
  if (!names.has('sticker_id'))
    d.exec('ALTER TABLE messages ADD COLUMN sticker_id TEXT REFERENCES stickers(id) ON DELETE SET NULL');
  ensuredForPath = p;
}

// ---------------------------------------------------------------------------
// Bot @username rules — 复用 Phase 1B 用户名规则 + “以 bot 结尾”
// ---------------------------------------------------------------------------
export const BOT_RESERVED_COMMANDS = ['/help', '/start'] as const;

export function validateBotUsername(raw: string): { ok: true; value: string } | { ok: false; code: string; reason: string } {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value.length < 3 || value.length > 32)
    return { ok: false, code: 'INVALID_USERNAME', reason: 'Bot 用户名需为 3–32 个字符' };
  if (!/^[a-z][a-z0-9_]*$/.test(value))
    return { ok: false, code: 'INVALID_USERNAME', reason: 'Bot 用户名须以字母开头，仅含小写字母、数字、下划线' };
  if (!value.endsWith('bot'))
    return { ok: false, code: 'BOT_USERNAME_SUFFIX', reason: 'Bot 用户名必须以 bot 结尾' };
  if (USERNAME_RESERVED.has(value))
    return { ok: false, code: 'USERNAME_RESERVED', reason: '该用户名为保留名，不可注册' };
  return { ok: true, value };
}

/** 邮箱验证检查：status='active' 且 email_verified_at 非空。 */
export function isEmailVerified(userId: string): boolean {
  const row = getDb().prepare('SELECT status, email_verified_at FROM users WHERE id = ?').get(userId) as
    | { status: string; email_verified_at: string | null }
    | undefined;
  return !!row && row.status === 'active' && !!row.email_verified_at;
}

export interface BotRow {
  id: string;
  owner_id: string;
  user_id: string;
  username: string;
  token_hash: string;
  description: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export function getBot(id: string): BotRow | undefined {
  ensureBotsStickersSchema();
  return getDb().prepare('SELECT * FROM bots WHERE id = ?').get(id) as BotRow | undefined;
}

export function getBotByUsername(username: string): BotRow | undefined {
  ensureBotsStickersSchema();
  return getDb().prepare('SELECT * FROM bots WHERE lower(username) = lower(?)').get(username) as BotRow | undefined;
}

export interface BotCommandRow {
  id: string;
  bot_id: string;
  command: string;
  description: string;
  created_at: string;
}

export function listBotCommands(botId: string): BotCommandRow[] {
  ensureBotsStickersSchema();
  return getDb()
    .prepare('SELECT * FROM bot_commands WHERE bot_id = ? ORDER BY command ASC')
    .all(botId) as BotCommandRow[];
}

/** 序列化：永不输出 token_hash；token 只在创建返回值里出现一次。 */
export function serializeBot(b: BotRow, viewerId?: string): Record<string, unknown> {
  return {
    id: b.id,
    owner_id: b.owner_id,
    user_id: b.user_id,
    username: b.username,
    public_link: `@${b.username}`,
    description: b.description,
    is_active: !!b.is_active,
    is_owner: viewerId ? b.owner_id === viewerId : undefined,
    commands: listBotCommands(b.id).map((c) => ({ command: c.command, description: c.description })),
    reserved_commands: [...BOT_RESERVED_COMMANDS],
    created_at: b.created_at,
    updated_at: b.updated_at,
  };
}

export function listBots(ownerId: string): BotRow[] {
  ensureBotsStickersSchema();
  return getDb().prepare('SELECT * FROM bots WHERE owner_id = ? ORDER BY created_at DESC').all(ownerId) as BotRow[];
}

function newBotToken(): string {
  return `mnbot_${randomBytes(32).toString('base64url')}`;
}

function allocatePublicId(d: ReturnType<typeof getDb>): string {
  for (let i = 0; i < 20; i++) {
    const cand = generatePublicId();
    if (!d.prepare('SELECT 1 FROM users WHERE public_id = ?').get(cand)) return cand;
  }
  throw new Error('无法分配 Messenger ID');
}

/**
 * 创建 Bot。Bot 自身账号行写入 users（status='active'、邮箱已验证，
 * 密码为随机不可知值；Bot 不可登录——登录需邮箱 + 密码，Bot 邮箱为内部
 * bots.local 域且密码无人知晓）。返回的 token 只显示一次，调用方须当即
 * 展示给创建者，之后任何接口都不再返回。
 */
export function createBot(
  ownerId: string,
  input: { username: string; description?: string | null },
): { bot: BotRow; token: string } {
  ensureBotsStickersSchema();
  if (!isEmailVerified(ownerId))
    fail('创建 Bot 需要先验证邮箱', 403, 'EMAIL_NOT_VERIFIED');
  const v = validateBotUsername(input.username);
  if (!v.ok) fail(v.reason, 400, v.code);
  const description = input.description ? String(input.description).slice(0, 500) : null;
  const d = getDb();
  if (d.prepare('SELECT 1 FROM bots WHERE lower(username) = lower(?)').get(v.value))
    fail('该 Bot 用户名已被占用', 409, 'USERNAME_EXISTS');
  if (d.prepare('SELECT 1 FROM users WHERE lower(username) = lower(?)').get(v.value))
    fail('该用户名已被用户占用', 409, 'USERNAME_EXISTS');
  if (d.prepare('SELECT 1 FROM channels WHERE lower(username) = lower(?)').get(v.value))
    fail('该用户名已被频道占用', 409, 'USERNAME_EXISTS');
  const now = nowIso();
  const botId = uuidv7();
  const botUserId = uuidv7();
  const token = newBotToken();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO users (id, public_id, email, username, password_hash, status, email_verified_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    ).run(
      botUserId, allocatePublicId(d), `bot_${v.value}@bots.local`, v.value,
      hashPassword(randomBytes(32).toString('base64url')), now, now, now,
    );
    d.prepare(
      `INSERT INTO user_profiles (user_id, display_name, bio, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(botUserId, v.value, description, now, now);
    d.prepare(
      `INSERT INTO bots (id, owner_id, user_id, username, token_hash, description, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(botId, ownerId, botUserId, v.value, sha256(token), description, now, now);
  });
  tx();
  audit('bot_create', ownerId, { bot_id: botId, username: v.value }, 'bot', botId);
  return { bot: getBot(botId)!, token };
}

export function updateBot(
  botId: string,
  ownerId: string,
  patch: { description?: string | null; is_active?: boolean },
): BotRow {
  ensureBotsStickersSchema();
  const b = getBot(botId);
  if (!b) fail('Bot 不存在', 404, 'NOT_FOUND');
  if (b.owner_id !== ownerId) fail('仅 Bot 所有者可修改', 403, 'FORBIDDEN');
  const d = getDb();
  const now = nowIso();
  if (patch.description !== undefined) {
    d.prepare('UPDATE bots SET description = ?, updated_at = ? WHERE id = ?').run(
      patch.description ? String(patch.description).slice(0, 500) : null, now, botId,
    );
    d.prepare('UPDATE user_profiles SET bio = ?, updated_at = ? WHERE user_id = ?').run(
      patch.description ? String(patch.description).slice(0, 500) : null, now, b.user_id,
    );
  }
  if (patch.is_active !== undefined) {
    d.prepare('UPDATE bots SET is_active = ?, updated_at = ? WHERE id = ?').run(patch.is_active ? 1 : 0, now, botId);
  }
  audit('bot_update', ownerId, { bot_id: botId }, 'bot', botId);
  return getBot(botId)!;
}

/** 吊销 Bot token：旧 token 立即失效（哈希被随机值覆盖）。新 token 不在此生成——需重新创建 Bot。 */
export function revokeBotToken(botId: string, ownerId: string): void {
  ensureBotsStickersSchema();
  const b = getBot(botId);
  if (!b) fail('Bot 不存在', 404, 'NOT_FOUND');
  if (b.owner_id !== ownerId) fail('仅 Bot 所有者可吊销 token', 403, 'FORBIDDEN');
  getDb().prepare('UPDATE bots SET token_hash = ?, updated_at = ? WHERE id = ?').run(
    sha256(randomBytes(32).toString('base64url')), nowIso(), botId,
  );
  audit('bot_token_revoke', ownerId, { bot_id: botId }, 'bot', botId);
}

// ---------------------------------------------------------------------------
// 命令配置 — /help 与 /start 为保留命令，不可自定义、不可删除
// ---------------------------------------------------------------------------
export function validateBotCommand(raw: string): { ok: true; value: string } | { ok: false; reason: string } {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!/^\/[a-z0-9_]{1,32}$/.test(value)) return { ok: false, reason: '命令须为 / 开头、1–32 字符，仅含小写字母、数字、下划线' };
  if ((BOT_RESERVED_COMMANDS as readonly string[]).includes(value))
    return { ok: false, reason: `${value} 为保留命令，不可自定义` };
  return { ok: true, value };
}

/** 全量替换某 Bot 的自定义命令（空数组 = 清空）。返回替换后的列表。 */
export function setBotCommands(
  botId: string,
  ownerId: string,
  commands: { command: string; description: string }[],
): BotCommandRow[] {
  ensureBotsStickersSchema();
  const b = getBot(botId);
  if (!b) fail('Bot 不存在', 404, 'NOT_FOUND');
  if (b.owner_id !== ownerId) fail('仅 Bot 所有者可配置命令', 403, 'FORBIDDEN');
  const seen = new Set<string>();
  const clean: { command: string; description: string }[] = [];
  for (const c of commands) {
    const v = validateBotCommand(c.command);
    if (!v.ok) fail(v.reason, 400, 'INVALID_COMMAND');
    if (seen.has(v.value)) fail(`命令 ${v.value} 重复`, 400, 'DUPLICATE_COMMAND');
    seen.add(v.value);
    const desc = String(c.description ?? '').trim();
    if (desc.length < 1 || desc.length > 200) fail('命令描述需为 1–200 个字符', 400, 'INVALID_COMMAND');
    clean.push({ command: v.value, description: desc });
  }
  const d = getDb();
  const now = nowIso();
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM bot_commands WHERE bot_id = ?').run(botId);
    const stmt = d.prepare(
      'INSERT INTO bot_commands (id, bot_id, command, description, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    for (const c of clean) stmt.run(uuidv7(), botId, c.command, c.description, now);
  });
  tx();
  audit('bot_commands_set', ownerId, { bot_id: botId, count: clean.length }, 'bot', botId);
  return listBotCommands(botId);
}

/** 删除一条自定义命令（保留命令不可删）。 */
export function deleteBotCommand(botId: string, ownerId: string, commandRaw: string): void {
  ensureBotsStickersSchema();
  const b = getBot(botId);
  if (!b) fail('Bot 不存在', 404, 'NOT_FOUND');
  if (b.owner_id !== ownerId) fail('仅 Bot 所有者可配置命令', 403, 'FORBIDDEN');
  const cmd = String(commandRaw ?? '').trim().toLowerCase();
  if ((BOT_RESERVED_COMMANDS as readonly string[]).includes(cmd))
    fail(`${cmd} 为保留命令，不可删除`, 400, 'RESERVED_COMMAND');
  const r = getDb().prepare('DELETE FROM bot_commands WHERE bot_id = ? AND command = ?').run(botId, cmd);
  if (r.changes === 0) fail('命令不存在', 404, 'NOT_FOUND');
  audit('bot_command_delete', ownerId, { bot_id: botId, command: cmd }, 'bot', botId);
}

// ---------------------------------------------------------------------------
// Mock 应答 — 先入库后返回；实时广播由 server.js 的 500ms 轮询以
// 'message.new' 推出（与普通消息同一机制；'bot.message' 独立事件名需
// 改 server.js，不在 Phase 2 本文件分区内，见报告）。
// ---------------------------------------------------------------------------
function insertBotMessage(
  conversationId: string,
  botUserId: string,
  botId: string,
  clientMessageId: string,
  body: string,
): Record<string, unknown> {
  const d = getDb();
  const now = nowIso();
  const id = uuidv7();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO messages (id, conversation_id, sender_id, client_message_id, type, body, via_bot_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'text', ?, ?, 'sent', ?, ?)`,
    ).run(id, conversationId, botUserId, clientMessageId, body, botId, now, now);
    const members = d.prepare(
      'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND left_at IS NULL',
    ).all(conversationId) as { user_id: string }[];
    const stmt = d.prepare(
      `INSERT INTO message_receipts (id, message_id, user_id, status, created_at, updated_at) VALUES (?, ?, ?, 'delivered', ?, ?)`,
    );
    for (const m of members) {
      if (m.user_id === botUserId) continue;
      stmt.run(uuidv7(), id, m.user_id, now, now);
    }
    d.prepare(
      `UPDATE conversations SET last_message_id = ?, last_message_at = ?, last_message_preview = ?, updated_at = ? WHERE id = ?`,
    ).run(id, now, body.slice(0, 60), now, conversationId);
  });
  tx();
  return d.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Record<string, unknown>;
}

export function buildHelpText(bot: BotRow, custom: BotCommandRow[]): string {
  const lines = [
    `我是 @${bot.username}${bot.description ? `：${bot.description}` : ''}`,
    '可用命令：',
    '/start — 开始使用',
    '/help — 查看本帮助',
  ];
  for (const c of custom) lines.push(`${c.command} — ${c.description}`);
  lines.push('（本地 Mock Bot：命令在本地应答，不接公网 Webhook）');
  return lines.join('\n');
}

export interface BotReply {
  replied: boolean;
  text: string | null;
  message: Record<string, unknown> | null;
  inline_keyboard?: { text: string; callback_data: string }[][];
}

function replyInConversation(
  bot: BotRow,
  conversationId: string,
  text: string,
  inlineKeyboard?: { text: string; callback_data: string }[][],
): BotReply {
  const message = insertBotMessage(conversationId, bot.user_id, bot.id, uuidv7(), text);
  audit('bot_reply', bot.owner_id, { bot_id: bot.id, conversation_id: conversationId }, 'bot', bot.id);
  return { replied: true, text, message, inline_keyboard: inlineKeyboard };
}

/**
 * 处理发给 Bot 的文本（Mock webhook 入口调用）。
 * 仅当 sender 是该会话成员时才应答；Bot 绝不主动发起会话。
 * 非命令文本不回复（replied=false），避免 Bot 在群里刷屏。
 */
export function handleBotMessage(input: {
  botId: string;
  conversationId: string;
  senderId: string;
  text: string;
}): BotReply {
  ensureBotsStickersSchema();
  const bot = getBot(input.botId);
  if (!bot) fail('Bot 不存在', 404, 'NOT_FOUND');
  if (!bot.is_active) fail('Bot 已停用', 403, 'BOT_INACTIVE');
  if (!isMember(input.conversationId, input.senderId))
    fail('Bot 仅在成员会话内应答', 403, 'NOT_MEMBER');
  const text = String(input.text ?? '').trim();
  const first = text.split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!first.startsWith('/')) return { replied: false, text: null, message: null };
  const custom = listBotCommands(bot.id);
  if (first === '/start') {
    return replyInConversation(
      bot, input.conversationId,
      `你好，我是 @${bot.username}。发送 /help 查看可用命令。`,
      [[{ text: '查看命令', callback_data: `bot:${bot.id}:help` }]],
    );
  }
  if (first === '/help') {
    return replyInConversation(
      bot, input.conversationId, buildHelpText(bot, custom),
      [[{ text: '关于', callback_data: `bot:${bot.id}:about` }]],
    );
  }
  const hit = custom.find((c) => c.command === first);
  if (hit) {
    // Mock 回显：按命令描述应答，不执行任何外部动作。
    return replyInConversation(bot, input.conversationId, `${hit.command}：${hit.description}（Mock 回复）`);
  }
  return replyInConversation(bot, input.conversationId, `未知命令 ${first}，发送 /help 查看可用命令。`);
}

/**
 * 内联按钮回调：callback_data 格式 `bot:<botId>:<action>`，
 * action ∈ help | about。回调同样只在成员会话内生效，并以 Bot 身份回一条消息。
 */
export function handleCallbackQuery(input: {
  botId: string;
  conversationId: string;
  senderId: string;
  callbackData: string;
}): BotReply {
  ensureBotsStickersSchema();
  const bot = getBot(input.botId);
  if (!bot) fail('Bot 不存在', 404, 'NOT_FOUND');
  if (!bot.is_active) fail('Bot 已停用', 403, 'BOT_INACTIVE');
  if (!isMember(input.conversationId, input.senderId))
    fail('Bot 仅在成员会话内应答', 403, 'NOT_MEMBER');
  const m = /^bot:([^:]+):([a-z]+)$/.exec(String(input.callbackData ?? '').trim());
  if (!m || m[1] !== bot.id) fail('回调数据无效', 400, 'INVALID_CALLBACK');
  const action = m[2];
  if (action === 'help') {
    return replyInConversation(bot, input.conversationId, buildHelpText(bot, listBotCommands(bot.id)));
  }
  if (action === 'about') {
    return replyInConversation(bot, input.conversationId, `@${bot.username}${bot.description ? `：${bot.description}` : '（暂无简介）'}`);
  }
  fail('未知回调动作', 400, 'INVALID_CALLBACK');
}

// ---------------------------------------------------------------------------
// 举报评分复用 — Bot 消息走同一举报评分：reports API 的 target_type
// 已含 'bot'（Phase 1B）；本函数即 scoreReport 的 Bot 侧入口，
// 评分只作审核建议，永不自动封禁（moderation.ts 规则不变）。
// ---------------------------------------------------------------------------
export function scoreBotReport(r: ReportInput): { score: number; level: 'low' | 'medium' | 'high' } {
  return scoreReport(r);
}
