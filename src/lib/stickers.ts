// Phase 2 service layer: sticker packs (static only) + send sticker.
// 贴纸只用自有原创 SVG（public/stickers/，见 STICKERS_REPORT.md 合规声明）；
// 严禁盗用 Telegram / LINE / 第三方贴纸素材。动画 TGS 与 GIF 外接是
// Phase 3 内容，本层不做：file_key 只接受静态 .svg/.png/.webp。
// 一包上限 120 张（Telegram Bot API 口径，方案 §3.6）。
// 用户上传贴纸先审后发（复用举报审核链：reports.target_type 已含
// 'sticker_pack'，Phase 1B）；本层只建包/装包/发贴纸，不做审核队列。
import { getDb, audit } from './db';
import { uuidv7, nowIso } from './ids';
import { ApiError, ensureBotsStickersSchema } from './bots';
import { isMember } from './chat';

export { ApiError };

function fail(message: string, status = 400, code = 'BAD_REQUEST'): never {
  throw new ApiError(message, status, code);
}

export const MAX_STICKERS_PER_PACK = 120;

/** 首发官方包：12 张自有原创 SVG（public/stickers/mn-*.svg）。 */
export const OFFICIAL_PACK_SHORT_NAME = 'mn_daily';
export const OFFICIAL_PACK_TITLE = '日常小贴';
export const OFFICIAL_STICKERS: { file_key: string; emoji: string; sort_order: number }[] = [
  { file_key: 'stickers/mn-smile.svg', emoji: '😊', sort_order: 1 },
  { file_key: 'stickers/mn-laugh.svg', emoji: '😂', sort_order: 2 },
  { file_key: 'stickers/mn-wink.svg', emoji: '😉', sort_order: 3 },
  { file_key: 'stickers/mn-love.svg', emoji: '😍', sort_order: 4 },
  { file_key: 'stickers/mn-cool.svg', emoji: '😎', sort_order: 5 },
  { file_key: 'stickers/mn-sleepy.svg', emoji: '😴', sort_order: 6 },
  { file_key: 'stickers/mn-surprised.svg', emoji: '😲', sort_order: 7 },
  { file_key: 'stickers/mn-thinking.svg', emoji: '🤔', sort_order: 8 },
  { file_key: 'stickers/mn-party.svg', emoji: '🥳', sort_order: 9 },
  { file_key: 'stickers/mn-cry.svg', emoji: '😭', sort_order: 10 },
  { file_key: 'stickers/mn-angry.svg', emoji: '😡', sort_order: 11 },
  { file_key: 'stickers/mn-ok.svg', emoji: '👌', sort_order: 12 },
];

export interface StickerPackRow {
  id: string;
  owner_id: string;
  title: string;
  short_name: string;
  is_official: number;
  created_at: string;
  updated_at: string;
}

export interface StickerRow {
  id: string;
  pack_id: string;
  file_key: string;
  emoji: string | null;
  sort_order: number;
  created_at: string;
}

export function getPack(id: string): StickerPackRow | undefined {
  ensureBotsStickersSchema();
  return getDb().prepare('SELECT * FROM sticker_packs WHERE id = ?').get(id) as StickerPackRow | undefined;
}

export function getPackByShortName(shortName: string): StickerPackRow | undefined {
  ensureBotsStickersSchema();
  return getDb().prepare('SELECT * FROM sticker_packs WHERE lower(short_name) = lower(?)').get(shortName) as
    | StickerPackRow
    | undefined;
}

export function listStickers(packId: string): StickerRow[] {
  ensureBotsStickersSchema();
  return getDb()
    .prepare('SELECT * FROM stickers WHERE pack_id = ? ORDER BY sort_order ASC, created_at ASC')
    .all(packId) as StickerRow[];
}

export function serializeSticker(s: StickerRow): Record<string, unknown> {
  return { id: s.id, pack_id: s.pack_id, file_key: s.file_key, url: `/${s.file_key}`, emoji: s.emoji, sort_order: s.sort_order };
}

export function serializePack(p: StickerPackRow, viewerId?: string): Record<string, unknown> {
  const d = getDb();
  const installed = viewerId
    ? !!d.prepare('SELECT 1 FROM user_sticker_packs WHERE user_id = ? AND pack_id = ?').get(viewerId, p.id)
    : false;
  return {
    id: p.id,
    owner_id: p.owner_id,
    title: p.title,
    short_name: p.short_name,
    is_official: !!p.is_official,
    is_owner: viewerId ? p.owner_id === viewerId : undefined,
    installed,
    sticker_count: listStickers(p.id).length,
    stickers: listStickers(p.id).map(serializeSticker),
    created_at: p.created_at,
  };
}

export function listPacks(viewerId: string): StickerPackRow[] {
  ensureBotsStickersSchema();
  return getDb().prepare('SELECT * FROM sticker_packs ORDER BY is_official DESC, created_at DESC').all() as StickerPackRow[];
}

export function listMyPacks(userId: string): StickerPackRow[] {
  ensureBotsStickersSchema();
  return getDb()
    .prepare(
      `SELECT p.* FROM sticker_packs p JOIN user_sticker_packs u ON u.pack_id = p.id
       WHERE u.user_id = ? ORDER BY u.installed_at DESC`,
    )
    .all(userId) as StickerPackRow[];
}

/**
 * 官方首发包幂等创建（short_name 唯一兜底）。ownerId 为触发创建的用户，
 * 仅作归属占位——官方包内容固定为 12 张原创 SVG，不可被该用户编辑
 * （编辑/删包接口只允许 owner 操作官方包以外的包，见 updatePack 守卫…
 * 注：本阶段 updatePack 未提供，官方包内容以迁移 + 本函数为准）。
 */
export function ensureOfficialPack(ownerId: string): StickerPackRow {
  ensureBotsStickersSchema();
  const existing = getPackByShortName(OFFICIAL_PACK_SHORT_NAME);
  if (existing) return existing;
  const d = getDb();
  const now = nowIso();
  const packId = uuidv7();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO sticker_packs (id, owner_id, title, short_name, is_official, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
    ).run(packId, ownerId, OFFICIAL_PACK_TITLE, OFFICIAL_PACK_SHORT_NAME, now, now);
    const stmt = d.prepare(
      'INSERT INTO stickers (id, pack_id, file_key, emoji, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const s of OFFICIAL_STICKERS) stmt.run(uuidv7(), packId, s.file_key, s.emoji, s.sort_order, now);
  });
  tx();
  audit('sticker_pack_create', ownerId, { pack_id: packId, official: true }, 'sticker_pack', packId);
  return getPack(packId)!;
}

export function validateShortName(raw: string): { ok: true; value: string } | { ok: false; reason: string } {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{2,31}$/.test(value))
    return { ok: false, reason: '贴纸包短名须为 3–32 字符，字母开头，仅含小写字母、数字、下划线' };
  return { ok: true, value };
}

export function createPack(
  ownerId: string,
  input: { title: string; short_name: string },
): StickerPackRow {
  ensureBotsStickersSchema();
  const title = String(input.title ?? '').trim();
  if (title.length < 1 || title.length > 64) fail('贴纸包标题需为 1–64 个字符', 400, 'INVALID_TITLE');
  const v = validateShortName(input.short_name);
  if (!v.ok) fail(v.reason, 400, 'INVALID_SHORT_NAME');
  const d = getDb();
  if (d.prepare('SELECT 1 FROM sticker_packs WHERE lower(short_name) = lower(?)').get(v.value))
    fail('该贴纸包短名已被占用', 409, 'SHORT_NAME_EXISTS');
  const now = nowIso();
  const id = uuidv7();
  d.prepare(
    `INSERT INTO sticker_packs (id, owner_id, title, short_name, is_official, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, ?)`,
  ).run(id, ownerId, title, v.value, now, now);
  audit('sticker_pack_create', ownerId, { pack_id: id }, 'sticker_pack', id);
  return getPack(id)!;
}

/** 向自有包里加一张静态贴纸（仅 owner；只接受 stickers/ 下的静态文件）。 */
export function addStickerToPack(
  packId: string,
  ownerId: string,
  input: { file_key: string; emoji?: string | null; sort_order?: number },
): StickerRow {
  ensureBotsStickersSchema();
  const p = getPack(packId);
  if (!p) fail('贴纸包不存在', 404, 'NOT_FOUND');
  if (p.is_official) fail('官方包内容固定，不可追加', 403, 'OFFICIAL_PACK_LOCKED');
  if (p.owner_id !== ownerId) fail('仅贴纸包所有者可添加贴纸', 403, 'FORBIDDEN');
  const fileKey = String(input.file_key ?? '').trim();
  if (!/^stickers\/[A-Za-z0-9._-]+\.(svg|png|webp)$/.test(fileKey))
    fail('贴纸文件须为 stickers/ 下的静态 .svg/.png/.webp（动画 TGS 为 Phase 3）', 400, 'INVALID_FILE_KEY');
  const d = getDb();
  const count = (d.prepare('SELECT count(*) AS n FROM stickers WHERE pack_id = ?').get(packId) as { n: number }).n;
  if (count >= MAX_STICKERS_PER_PACK) fail(`一包最多 ${MAX_STICKERS_PER_PACK} 张贴纸`, 409, 'PACK_LIMIT');
  const now = nowIso();
  const id = uuidv7();
  d.prepare(
    'INSERT INTO stickers (id, pack_id, file_key, emoji, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, packId, fileKey, input.emoji ? String(input.emoji).slice(0, 8) : null, input.sort_order ?? count + 1, now);
  return d.prepare('SELECT * FROM stickers WHERE id = ?').get(id) as StickerRow;
}

export function installPack(userId: string, packId: string): { installed: boolean; deduped: boolean } {
  ensureBotsStickersSchema();
  const p = getPack(packId);
  if (!p) fail('贴纸包不存在', 404, 'NOT_FOUND');
  const d = getDb();
  if (d.prepare('SELECT 1 FROM user_sticker_packs WHERE user_id = ? AND pack_id = ?').get(userId, packId)) {
    return { installed: true, deduped: true };
  }
  d.prepare(
    'INSERT INTO user_sticker_packs (id, user_id, pack_id, installed_at) VALUES (?, ?, ?, ?)',
  ).run(uuidv7(), userId, packId, nowIso());
  audit('sticker_pack_install', userId, { pack_id: packId }, 'sticker_pack', packId);
  return { installed: true, deduped: false };
}

export function uninstallPack(userId: string, packId: string): { installed: boolean; was_installed: boolean } {
  ensureBotsStickersSchema();
  const p = getPack(packId);
  if (!p) fail('贴纸包不存在', 404, 'NOT_FOUND');
  const r = getDb().prepare('DELETE FROM user_sticker_packs WHERE user_id = ? AND pack_id = ?').run(userId, packId);
  if (r.changes > 0) audit('sticker_pack_uninstall', userId, { pack_id: packId }, 'sticker_pack', packId);
  return { installed: false, was_installed: r.changes > 0 };
}

export function isPackInstalled(userId: string, packId: string): boolean {
  ensureBotsStickersSchema();
  return !!getDb().prepare('SELECT 1 FROM user_sticker_packs WHERE user_id = ? AND pack_id = ?').get(userId, packId);
}

/**
 * 发送贴纸消息：type='sticker'，sticker_id 落库，body 存对应 emoji 作
 * 纯文本兜底。发送者须已安装该贴纸包（官方包也须先安装——面板一键安装）。
 * 先入库后返回；实时广播走 server.js 现有 500ms 轮询 'message.new'。
 * 注：src/lib/chat.ts 的 sendMessage 不支持 sticker/via_bot_id 字段，
 * 故此处直接落库（与 sendMessage 同款 receipts + 会话快照逻辑）。
 */
export function sendStickerMessage(input: {
  conversationId: string;
  senderId: string;
  stickerId: string;
  clientMessageId?: string;
}): { message: Record<string, unknown>; deduped: boolean } {
  ensureBotsStickersSchema();
  const d = getDb();
  const clientMessageId = input.clientMessageId || uuidv7();
  const existing = d
    .prepare('SELECT * FROM messages WHERE conversation_id = ? AND sender_id = ? AND client_message_id = ?')
    .get(input.conversationId, input.senderId, clientMessageId) as Record<string, unknown> | undefined;
  if (existing) return { message: existing, deduped: true };
  if (!isMember(input.conversationId, input.senderId)) fail('不是该会话成员', 403, 'NOT_MEMBER');
  const st = d.prepare('SELECT * FROM stickers WHERE id = ?').get(input.stickerId) as StickerRow | undefined;
  if (!st) fail('贴纸不存在', 404, 'NOT_FOUND');
  if (!isPackInstalled(input.senderId, st.pack_id)) fail('请先安装该贴纸包', 403, 'PACK_NOT_INSTALLED');
  const now = nowIso();
  const id = uuidv7();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO messages (id, conversation_id, sender_id, client_message_id, type, body, sticker_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'sticker', ?, ?, 'sent', ?, ?)`,
    ).run(id, input.conversationId, input.senderId, clientMessageId, st.emoji ?? '', st.id, now, now);
    const members = d.prepare(
      'SELECT user_id FROM conversation_members WHERE conversation_id = ? AND left_at IS NULL',
    ).all(input.conversationId) as { user_id: string }[];
    const stmt = d.prepare(
      `INSERT INTO message_receipts (id, message_id, user_id, status, created_at, updated_at) VALUES (?, ?, ?, 'delivered', ?, ?)`,
    );
    for (const m of members) {
      if (m.user_id === input.senderId) continue;
      stmt.run(uuidv7(), id, m.user_id, now, now);
    }
    d.prepare(
      `UPDATE conversations SET last_message_id = ?, last_message_at = ?, last_message_preview = ?, updated_at = ? WHERE id = ?`,
    ).run(id, now, '[贴纸]', now, input.conversationId);
  });
  tx();
  audit('sticker_send', input.senderId, { conversation_id: input.conversationId, sticker_id: st.id }, 'message', id);
  return { message: d.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Record<string, unknown>, deduped: false };
}
