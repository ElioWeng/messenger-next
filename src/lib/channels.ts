// Phase 1B service layer: channels, @username, Saved Messages,
// channel post view counting (24h per-user dedup), pin/mute/archive.
// Pure DB operations on better-sqlite3 (local only); route handlers in
// app/api/* translate ApiError into HTTP statuses.
//
// Notes / honest limits:
// - Channel subscribers are NOT conversation_members: members could post
//   through the generic /api/conversations/[id]/messages route, which
//   Phase 1B does not own. Read access for subscribers is checked here
//   and in the channel posts route; only owner/admin may post.
// - Realtime: channel posts are messages in the channel conversation, so
//   the existing server.js 500ms poller already fans them out as
//   'message.new' (persist-first, same mechanism). A distinct
//   'channel.post' event name would need a server.js change, which is
//   outside Phase 1B backend ownership; it is NOT emitted. Same for
//   'channel.subscriber' / 'folder.update' (see report).
// - Rules kept unchanged: edit 15 min / recall 2 min (code uses `>`
//   comparison, so 15:00 / 2:00 sharp are still allowed), friend request
//   30 days, group max 200, Messenger ID 30-day cooldown.

import { getDb, audit } from './db';
import { uuidv7, nowIso } from './ids';
import { sendMessage, serializeMessage, type MessageRow } from './chat';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = 'BAD_REQUEST') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fail(message: string, status = 400, code = 'BAD_REQUEST'): never {
  throw new ApiError(message, status, code);
}

// ---------------------------------------------------------------------------
// @username rules (Phase 1B, stricter than the Phase 1A registration
// validator in rules.ts, which also allows '.': [a-z0-9_.]).
// Public username: globally unique, 3–32 chars [a-z0-9_], first char a
// letter, changeable at most once per 30 days (same window as Messenger ID).
// ---------------------------------------------------------------------------
export const USERNAME_CHANGE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_PINNED_CHATS = 5;
export const MAX_FOLDERS_PER_USER = 10;

export const USERNAME_RESERVED = new Set([
  'admin', 'administrator', 'support', 'telegram', 'messenger', 'system',
  'official', 'help', 'abuse', 'security', 'root', 'bot', 'bots',
  'channel', 'channels', 'saved', 'notifications', 'settings',
  'null', 'undefined', 'anonymous', 'messengernext', 'chatmos',
]);

export function validatePublicUsername(raw: string): { ok: true; value: string } | { ok: false; code: string; reason: string } {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value.length < 3 || value.length > 32)
    return { ok: false, code: 'INVALID_USERNAME', reason: '用户名需为 3–32 个字符' };
  if (!/^[a-z][a-z0-9_]*$/.test(value))
    return { ok: false, code: 'INVALID_USERNAME', reason: '用户名须以字母开头，仅含小写字母、数字、下划线' };
  if (USERNAME_RESERVED.has(value))
    return { ok: false, code: 'USERNAME_RESERVED', reason: '该用户名为保留名，不可注册' };
  return { ok: true, value };
}

export function canChangeUsername(
  lastChangedAtMs: number | null,
  nowMs: number = Date.now(),
): { ok: true } | { ok: false; reason: string; code: string } {
  if (lastChangedAtMs == null) return { ok: true };
  const elapsed = nowMs - lastChangedAtMs;
  if (elapsed < USERNAME_CHANGE_COOLDOWN_MS) {
    const daysLeft = Math.ceil((USERNAME_CHANGE_COOLDOWN_MS - elapsed) / (24 * 60 * 60 * 1000));
    return { ok: false, reason: `用户名每 30 天最多改一次，还需等待 ${daysLeft} 天`, code: 'USERNAME_COOLDOWN' };
  }
  return { ok: true };
}

/** Change my public username. Cooldown rejections return 409 (fixes the
 *  Phase 1A D9 inconsistency where the Messenger ID cooldown returned 429). */
export function changeUsername(userId: string, rawUsername: string): { username: string } {
  const v = validatePublicUsername(rawUsername);
  if (!v.ok) fail(v.reason, 400, v.code);
  const d = getDb();
  const row = d.prepare('SELECT username, username_changed_at FROM users WHERE id = ?').get(userId) as
    | { username: string; username_changed_at: string | null }
    | undefined;
  if (!row) fail('用户不存在', 404, 'NOT_FOUND');
  if (row.username.toLowerCase() === v.value) return { username: row.username };
  const check = canChangeUsername(row.username_changed_at ? new Date(row.username_changed_at).getTime() : null);
  if (!check.ok) fail(check.reason, 409, check.code);
  if (d.prepare('SELECT 1 FROM users WHERE lower(username) = lower(?) AND id <> ?').get(v.value, userId))
    fail('该用户名已被占用', 409, 'USERNAME_EXISTS');
  if (d.prepare('SELECT 1 FROM channels WHERE lower(username) = lower(?)').get(v.value))
    fail('该用户名已被频道占用', 409, 'USERNAME_EXISTS');
  const now = nowIso();
  d.prepare('UPDATE users SET username = ?, username_changed_at = ?, updated_at = ? WHERE id = ?').run(
    v.value, now, now, userId,
  );
  audit('profile_update', userId, { action: 'change_username', username: v.value }, 'user', userId);
  return { username: v.value };
}

/** Public lookup by @username (public fields only; caller hides non-searchable users). */
export function findPublicUserByUsername(name: string): Record<string, unknown> | null {
  const clean = String(name ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!clean) return null;
  const row = getDb()
    .prepare(
      `SELECT u.id, u.public_id, u.username, p.display_name, p.bio, p.avatar_attachment_id, p.region, p.is_searchable
       FROM users u JOIN user_profiles p ON p.user_id = u.id
       WHERE lower(u.username) = lower(?) AND u.status = 'active' AND u.deleted_at IS NULL`,
    )
    .get(clean) as Record<string, unknown> | undefined;
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------
export interface ChannelRow {
  id: string;
  owner_id: string;
  conversation_id: string;
  title: string;
  description: string | null;
  username: string | null;
  is_public: number;
  subscriber_count: number;
  discussion_group_id: string | null;
  created_at: string;
  updated_at: string;
}

export function getChannel(id: string): ChannelRow | undefined {
  return getDb().prepare('SELECT * FROM channels WHERE id = ?').get(id) as ChannelRow | undefined;
}

export function getChannelByConversation(conversationId: string): ChannelRow | undefined {
  return getDb().prepare('SELECT * FROM channels WHERE conversation_id = ?').get(conversationId) as
    | ChannelRow
    | undefined;
}

export function isChannelOwner(channelId: string, userId: string): boolean {
  const c = getChannel(channelId);
  return !!c && c.owner_id === userId;
}

export function isChannelAdmin(channelId: string, userId: string): boolean {
  const c = getChannel(channelId);
  if (!c) return false;
  if (c.owner_id === userId) return true;
  const m = getDb()
    .prepare(
      `SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND role IN ('owner','admin') AND left_at IS NULL`,
    )
    .get(c.conversation_id, userId);
  return !!m;
}

export function isSubscribed(channelId: string, userId: string): boolean {
  return !!getDb()
    .prepare('SELECT 1 FROM channel_subscriptions WHERE channel_id = ? AND user_id = ?')
    .get(channelId, userId);
}

/** May this user read the channel's posts / detail? Owner, conversation
 *  admins, or subscribers only — for public AND private channels alike.
 *  K5 修复：D2 的 UI 门（listMyChannels 只返回拥有/已订阅的频道）本就对未订阅者
 * 关闭，哪怕频道是公开的；但此前这里公开频道对任何登录用户都返回 true，
 * 导致未订阅者经 GET /api/channels/[id]/posts 直接读到帖子全文与频道标题
 * （UI 有门、API 无门）。is_public 现在只决定“能否直接订阅”，不再决定
 * 读权限；订阅入口（POST /api/channels/[id]/subscribe）不受影响。 */
export function canReadChannel(channelId: string, userId: string): boolean {
  const c = getChannel(channelId);
  if (!c) return false;
  if (isChannelAdmin(channelId, userId)) return true; // owner 亦在其中
  return isSubscribed(channelId, userId);
}

export function serializeChannel(c: ChannelRow, viewerId: string): Record<string, unknown> {
  return {
    id: c.id,
    owner_id: c.owner_id,
    conversation_id: c.conversation_id,
    title: c.title,
    description: c.description,
    username: c.username,
    public_link: c.username ? `/${c.username}` : null,
    is_public: !!c.is_public,
    subscriber_count: c.subscriber_count,
    discussion_group_id: c.discussion_group_id,
    is_owner: c.owner_id === viewerId,
    is_subscribed: isSubscribed(c.id, viewerId),
    is_admin: isChannelAdmin(c.id, viewerId),
    created_at: c.created_at,
    updated_at: c.updated_at,
  };
}

export function createChannel(
  ownerId: string,
  input: { title: string; description?: string | null; username?: string | null; is_public?: boolean },
): ChannelRow {
  const title = String(input.title ?? '').trim();
  if (title.length < 1 || title.length > 64) fail('频道标题需为 1–64 个字符', 400, 'INVALID_TITLE');
  const description = input.description ? String(input.description).slice(0, 500) : null;
  let username: string | null = null;
  if (input.username !== undefined && input.username !== null && String(input.username).trim() !== '') {
    const v = validatePublicUsername(String(input.username));
    if (!v.ok) fail(v.reason, 400, v.code);
    username = v.value;
  }
  const d = getDb();
  if (username) {
    if (d.prepare('SELECT 1 FROM channels WHERE lower(username) = lower(?)').get(username))
      fail('该用户名已被频道占用', 409, 'USERNAME_EXISTS');
    if (d.prepare('SELECT 1 FROM users WHERE lower(username) = lower(?)').get(username))
      fail('该用户名已被用户占用', 409, 'USERNAME_EXISTS');
  }
  const now = nowIso();
  const channelId = uuidv7();
  const convId = uuidv7();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO conversations (id, type, kind, title, created_by, created_at, updated_at)
       VALUES (?, 'channel', 'channel', ?, ?, ?, ?)`,
    ).run(convId, title, ownerId, now, now);
    d.prepare(
      `INSERT INTO channels (id, owner_id, conversation_id, title, description, username, is_public, subscriber_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(channelId, ownerId, convId, title, description, username, input.is_public === false ? 0 : 1, now, now);
    d.prepare(
      `INSERT INTO conversation_members (id, conversation_id, user_id, role, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'owner', ?, ?, ?)`,
    ).run(uuidv7(), convId, ownerId, now, now, now);
  });
  tx();
  audit('channel_create', ownerId, { channel_id: channelId }, 'channel', channelId);
  return getChannel(channelId)!;
}

export function updateChannel(
  channelId: string,
  userId: string,
  patch: { title?: string; description?: string | null; username?: string | null; is_public?: boolean },
): ChannelRow {
  const c = getChannel(channelId);
  if (!c) fail('频道不存在', 404, 'NOT_FOUND');
  if (c.owner_id !== userId) fail('仅频道主可编辑频道', 403, 'FORBIDDEN');
  const d = getDb();
  const now = nowIso();
  if (patch.title !== undefined) {
    const t = String(patch.title).trim();
    if (t.length < 1 || t.length > 64) fail('频道标题需为 1–64 个字符', 400, 'INVALID_TITLE');
    d.prepare('UPDATE channels SET title = ?, updated_at = ? WHERE id = ?').run(t, now, channelId);
    d.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(t, now, c.conversation_id);
  }
  if (patch.description !== undefined) {
    const desc = patch.description ? String(patch.description).slice(0, 500) : null;
    d.prepare('UPDATE channels SET description = ?, updated_at = ? WHERE id = ?').run(desc, now, channelId);
  }
  if (patch.is_public !== undefined) {
    d.prepare('UPDATE channels SET is_public = ?, updated_at = ? WHERE id = ?').run(
      patch.is_public ? 1 : 0, now, channelId,
    );
  }
  if (patch.username !== undefined) {
    let username: string | null = null;
    if (patch.username !== null && String(patch.username).trim() !== '') {
      const v = validatePublicUsername(String(patch.username));
      if (!v.ok) fail(v.reason, 400, v.code);
      username = v.value;
      if (d.prepare('SELECT 1 FROM channels WHERE lower(username) = lower(?) AND id <> ?').get(username, channelId))
        fail('该用户名已被频道占用', 409, 'USERNAME_EXISTS');
      if (d.prepare('SELECT 1 FROM users WHERE lower(username) = lower(?)').get(username))
        fail('该用户名已被用户占用', 409, 'USERNAME_EXISTS');
    }
    d.prepare('UPDATE channels SET username = ?, updated_at = ? WHERE id = ?').run(username, now, channelId);
  }
  audit('channel_update', userId, { channel_id: channelId }, 'channel', channelId);
  return getChannel(channelId)!;
}

export function deleteChannel(channelId: string, userId: string): void {
  const c = getChannel(channelId);
  if (!c) fail('频道不存在', 404, 'NOT_FOUND');
  if (c.owner_id !== userId) fail('仅频道主可解散频道', 403, 'FORBIDDEN');
  const d = getDb();
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM channel_subscriptions WHERE channel_id = ?').run(channelId);
    d.prepare('DELETE FROM channels WHERE id = ?').run(channelId);
    d.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(c.conversation_id);
    d.prepare('DELETE FROM conversations WHERE id = ?').run(c.conversation_id);
  });
  tx();
  audit('channel_delete', userId, { channel_id: channelId }, 'channel', channelId);
}

/** Channels I own or subscribe to, newest first. */
export function listMyChannels(userId: string): ChannelRow[] {
  return getDb()
    .prepare(
      `SELECT ch.* FROM channels ch
       WHERE ch.owner_id = ?
          OR EXISTS (SELECT 1 FROM channel_subscriptions s WHERE s.channel_id = ch.id AND s.user_id = ?)
       ORDER BY ch.created_at DESC`,
    )
    .all(userId, userId) as ChannelRow[];
}

function recountSubscribers(d: ReturnType<typeof getDb>, channelId: string): number {
  const n = (d.prepare('SELECT count(*) AS n FROM channel_subscriptions WHERE channel_id = ?').get(channelId) as { n: number }).n;
  d.prepare('UPDATE channels SET subscriber_count = ? WHERE id = ?').run(n, channelId);
  return n;
}

export function subscribeChannel(
  channelId: string,
  userId: string,
  opts: { muted?: boolean } = {},
): { subscribed: boolean; deduped: boolean; subscriber_count: number } {
  const c = getChannel(channelId);
  if (!c) fail('频道不存在', 404, 'NOT_FOUND');
  if (c.owner_id === userId) fail('频道主无需订阅自己的频道', 409, 'CHANNEL_OWNER');
  if (!c.is_public) fail('私密频道暂不支持直接订阅', 403, 'NOT_PUBLIC');
  const d = getDb();
  if (isSubscribed(channelId, userId)) {
    return { subscribed: true, deduped: true, subscriber_count: c.subscriber_count };
  }
  const now = nowIso();
  d.prepare(
    `INSERT INTO channel_subscriptions (id, channel_id, user_id, muted, subscribed_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(uuidv7(), channelId, userId, opts.muted ? 1 : 0, now);
  const n = recountSubscribers(d, channelId);
  audit('channel_subscribe', userId, { channel_id: channelId }, 'channel', channelId);
  return { subscribed: true, deduped: false, subscriber_count: n };
}

export function unsubscribeChannel(
  channelId: string,
  userId: string,
): { subscribed: boolean; was_subscribed: boolean; subscriber_count: number } {
  const c = getChannel(channelId);
  if (!c) fail('频道不存在', 404, 'NOT_FOUND');
  if (c.owner_id === userId) fail('频道主不可取消订阅自己的频道', 409, 'CHANNEL_OWNER');
  const d = getDb();
  const r = d.prepare('DELETE FROM channel_subscriptions WHERE channel_id = ? AND user_id = ?').run(channelId, userId);
  const n = recountSubscribers(d, channelId);
  if (r.changes > 0) audit('channel_unsubscribe', userId, { channel_id: channelId }, 'channel', channelId);
  return { subscribed: false, was_subscribed: r.changes > 0, subscriber_count: n };
}

// ---------------------------------------------------------------------------
// Channel posts (messages in the channel conversation; posted as the channel)
// ---------------------------------------------------------------------------
export function postToChannel(
  channelId: string,
  senderId: string,
  input: { client_message_id?: string; body: string },
): { message: MessageRow; deduped: boolean } {
  const c = getChannel(channelId);
  if (!c) fail('频道不存在', 404, 'NOT_FOUND');
  if (!isChannelAdmin(channelId, senderId)) fail('仅频道管理员可发帖', 403, 'NOT_CHANNEL_ADMIN');
  const body = String(input.body ?? '');
  if (!body.trim()) fail('帖子内容为空', 400);
  if (body.length > 8000) fail('单条帖子最多 8000 字符', 400, 'TOO_LONG');
  // Persist first, then the server.js 500ms poller broadcasts it as
  // 'message.new' to the channel conversation (same as 1v1 messages).
  const { message, deduped } = sendMessage({
    conversationId: c.conversation_id,
    senderId,
    clientMessageId: input.client_message_id || uuidv7(),
    type: 'text',
    body,
  });
  return { message, deduped };
}

export function serializeChannelPost(m: MessageRow, viewerId: string, channelName: string): Record<string, unknown> {
  return { ...serializeMessage(m, viewerId), channel_name: channelName, view_count: m.view_count ?? 0 };
}

export function listChannelPosts(
  channelId: string,
  opts: { before?: string | null; limit?: number } = {},
): MessageRow[] {
  const c = getChannel(channelId);
  if (!c) fail('频道不存在', 404, 'NOT_FOUND');
  const limit = Math.min(50, Math.max(1, opts.limit ?? 50));
  const d = getDb();
  if (opts.before) {
    return d
      .prepare(
        `SELECT * FROM messages WHERE conversation_id = ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(c.conversation_id, opts.before, limit) as MessageRow[];
  }
  return d
    .prepare(`SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(c.conversation_id, limit) as MessageRow[];
}

export const CHANNEL_VIEW_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Record one counted view for a channel post: deduped per (user, 24h).
 *  The author's own reads do not count. Returns the current view_count. */
export function recordChannelView(
  messageId: string,
  userId: string,
  nowMs: number = Date.now(),
): { counted: boolean; view_count: number } {
  const d = getDb();
  const m = d.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as MessageRow | undefined;
  if (!m) fail('消息不存在', 404, 'NOT_FOUND');
  const ch = getChannelByConversation(m.conversation_id);
  if (!ch) fail('该消息不是频道帖子', 400, 'NOT_CHANNEL_POST');
  if (m.sender_id === userId) return { counted: false, view_count: m.view_count ?? 0 };
  const prev = d
    .prepare('SELECT viewed_at FROM channel_post_views WHERE message_id = ? AND user_id = ?')
    .get(messageId, userId) as { viewed_at: string } | undefined;
  if (prev && nowMs - new Date(prev.viewed_at).getTime() < CHANNEL_VIEW_WINDOW_MS) {
    return { counted: false, view_count: m.view_count ?? 0 };
  }
  const now = new Date(nowMs).toISOString();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO channel_post_views (id, message_id, user_id, viewed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(message_id, user_id) DO UPDATE SET viewed_at = excluded.viewed_at`,
    ).run(uuidv7(), messageId, userId, now);
    d.prepare('UPDATE messages SET view_count = view_count + 1 WHERE id = ?').run(messageId);
  });
  tx();
  const row = d.prepare('SELECT view_count FROM messages WHERE id = ?').get(messageId) as { view_count: number };
  return { counted: true, view_count: row.view_count };
}

// ---------------------------------------------------------------------------
// Saved Messages — reuses conversations (type='saved', kind='saved'),
// visible only to its owner. The forward route accepts it as a target
// because the owner is a member; discovery is via /api/users/me/saved-messages.
// ---------------------------------------------------------------------------
export function getOrCreateSavedMessages(userId: string): { conversation_id: string } {
  const d = getDb();
  const row = d
    .prepare(
      `SELECT cm.conversation_id AS id FROM conversation_members cm
       JOIN conversations c ON c.id = cm.conversation_id AND c.type = 'saved'
       WHERE cm.user_id = ? AND cm.left_at IS NULL LIMIT 1`,
    )
    .get(userId) as { id: string } | undefined;
  if (row) return { conversation_id: row.id };
  const now = nowIso();
  const convId = uuidv7();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO conversations (id, type, kind, title, created_by, created_at, updated_at)
       VALUES (?, 'saved', 'saved', 'Saved Messages', ?, ?, ?)`,
    ).run(convId, userId, now, now);
    d.prepare(
      `INSERT INTO conversation_members (id, conversation_id, user_id, role, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'owner', ?, ?, ?)`,
    ).run(uuidv7(), convId, userId, now, now, now);
  });
  tx();
  return { conversation_id: convId };
}

// ---------------------------------------------------------------------------
// Conversation organisation: pin (max 5) / mute / archive — per-member state.
// ---------------------------------------------------------------------------
export function getMemberState(conversationId: string, userId: string): Record<string, unknown> | undefined {
  return getDb()
    .prepare(
      `SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`,
    )
    .get(conversationId, userId) as Record<string, unknown> | undefined;
}

export function countPinnedChats(userId: string): number {
  return (
    getDb()
      .prepare(
        `SELECT count(*) AS n FROM conversation_members WHERE user_id = ? AND is_pinned = 1 AND left_at IS NULL`,
      )
      .get(userId) as { n: number }
  ).n;
}

export function togglePin(conversationId: string, userId: string): Record<string, unknown> {
  const m = getMemberState(conversationId, userId);
  if (!m) fail('不是该会话成员', 403, 'NOT_MEMBER');
  const d = getDb();
  const now = nowIso();
  if (m.is_pinned) {
    d.prepare(
      `UPDATE conversation_members SET is_pinned = 0, pinned_at = NULL, updated_at = ? WHERE conversation_id = ? AND user_id = ?`,
    ).run(now, conversationId, userId);
    return { conversation_id: conversationId, is_pinned: false, pinned_at: null };
  }
  if (countPinnedChats(userId) >= MAX_PINNED_CHATS)
    fail(`置顶会话最多 ${MAX_PINNED_CHATS} 个`, 409, 'PIN_LIMIT');
  d.prepare(
    `UPDATE conversation_members SET is_pinned = 1, pinned_at = ?, updated_at = ? WHERE conversation_id = ? AND user_id = ?`,
  ).run(now, now, conversationId, userId);
  return { conversation_id: conversationId, is_pinned: true, pinned_at: now };
}

export function toggleMute(conversationId: string, userId: string): Record<string, unknown> {
  const m = getMemberState(conversationId, userId);
  if (!m) fail('不是该会话成员', 403, 'NOT_MEMBER');
  const d = getDb();
  const now = nowIso();
  const next = m.is_muted ? 0 : 1;
  d.prepare(
    `UPDATE conversation_members SET is_muted = ?, updated_at = ? WHERE conversation_id = ? AND user_id = ?`,
  ).run(next, now, conversationId, userId);
  return { conversation_id: conversationId, is_muted: !!next };
}

export function toggleArchive(conversationId: string, userId: string): Record<string, unknown> {
  const m = getMemberState(conversationId, userId);
  if (!m) fail('不是该会话成员', 403, 'NOT_MEMBER');
  const d = getDb();
  const now = nowIso();
  if (m.is_archived) {
    d.prepare(
      `UPDATE conversation_members SET is_archived = 0, archived_at = NULL, updated_at = ? WHERE conversation_id = ? AND user_id = ?`,
    ).run(now, conversationId, userId);
    return { conversation_id: conversationId, is_archived: false, archived_at: null };
  }
  d.prepare(
    `UPDATE conversation_members SET is_archived = 1, archived_at = ?, updated_at = ? WHERE conversation_id = ? AND user_id = ?`,
  ).run(now, now, conversationId, userId);
  return { conversation_id: conversationId, is_archived: true, archived_at: now };
}

// ---------------------------------------------------------------------------
// Channel stats (Phase 2, F-10 统计部分；评论/讨论组为 Phase 3，不做)
// 口径：
// - subscriber_count：channel_subscriptions 实时 COUNT（非 channels 缓存列）。
// - post_count：频道会话中未撤回消息数（撤回帖不再可见，不计入）。
// - total_views：上述帖子 view_count 之和；avg_views_per_post = total / post_count
//   （无帖子时为 0，保留 2 位小数）。
// - trend：近 7 天（含今天，UTC 日期）按 channel_post_views.viewed_at 逐日聚合。
//   注意：channel_post_views 是去重表（每用户每帖只保留最近一次 viewed_at），
//   趋势反映“最近浏览落点”的逐日分布，不是精确的逐日浏览事件数；同一用户
//   24h 内重复浏览不产生新行。无新表（优先复用现有表，见报告）。
// - 仅频道管理员可见：非管理员 403 FORBIDDEN；频道不存在 404 NOT_FOUND。
// ---------------------------------------------------------------------------
export interface ChannelStatsDay {
  date: string;
  views: number;
}

export interface ChannelStats {
  channel_id: string;
  conversation_id: string;
  title: string;
  subscriber_count: number;
  post_count: number;
  total_views: number;
  avg_views_per_post: number;
  trend: ChannelStatsDay[];
  generated_at: string;
}

export function getChannelStats(
  channelId: string,
  viewerId: string,
  nowMs: number = Date.now(),
): ChannelStats {
  const c = getChannel(channelId);
  if (!c) fail('频道不存在', 404, 'NOT_FOUND');
  if (!isChannelAdmin(channelId, viewerId)) fail('仅频道管理员可查看统计', 403, 'FORBIDDEN');
  const d = getDb();
  const subscriber_count = (
    d.prepare('SELECT count(*) AS n FROM channel_subscriptions WHERE channel_id = ?').get(channelId) as { n: number }
  ).n;
  const posts = d
    .prepare(
      `SELECT view_count FROM messages WHERE conversation_id = ? AND is_recalled = 0`,
    )
    .all(c.conversation_id) as { view_count: number }[];
  const post_count = posts.length;
  const total_views = posts.reduce((s, p) => s + (p.view_count ?? 0), 0);
  const avg_views_per_post = post_count === 0 ? 0 : Math.round((total_views / post_count) * 100) / 100;
  // 近 7 天趋势（UTC 日期，零填充）。
  const days: ChannelStatsDay[] = [];
  for (let i = 6; i >= 0; i--) {
    const date = new Date(nowMs - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    days.push({ date, views: 0 });
  }
  const byDay = new Map(days.map((x) => [x.date, x]));
  const rows = d
    .prepare(
      `SELECT substr(v.viewed_at, 1, 10) AS day, count(*) AS n
       FROM channel_post_views v JOIN messages m ON m.id = v.message_id
       WHERE m.conversation_id = ? AND substr(v.viewed_at, 1, 10) >= ?
       GROUP BY day`,
    )
    .all(c.conversation_id, days[0].date) as { day: string; n: number }[];
  for (const r of rows) {
    const slot = byDay.get(r.day);
    if (slot) slot.views = r.n;
  }
  return {
    channel_id: c.id,
    conversation_id: c.conversation_id,
    title: c.title,
    subscriber_count,
    post_count,
    total_views,
    avg_views_per_post,
    trend: days,
    generated_at: new Date(nowMs).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Conversation list (Phase 2 归档根治：服务端返回 is_archived)。
// 原 app/api/conversations/route.ts 的查询逻辑原样移入此处（置顶优先、
// 最后消息倒序、上限 200（Route A B-6：由 50 提到 200，仍为已知上限）、
// 未读数实时计算、1v1 附 peer），仅新增：
// - 每行返回 is_archived: boolean（取 conversation_members.is_archived，
//   该列 Phase 1B 已持久化，此前列表接口未返回）；
// - opts.archived 过滤：true 只返回已归档，false 只返回未归档，不传返回全部
//   （保持旧行为：ConversationList 仍在客户端按 is_archived 分主列表/已归档区）。
// ---------------------------------------------------------------------------
export function listUserConversations(
  userId: string,
  opts: { archived?: boolean } = {},
): Record<string, unknown>[] {
  const d = getDb();
  const archivedFilter =
    opts.archived === true ? ' AND cm.is_archived = 1' : opts.archived === false ? ' AND cm.is_archived = 0' : '';
  const rows = d
    .prepare(
      `SELECT c.id, c.type, c.title, c.last_message_preview, c.last_message_at,
              cm.is_muted, cm.is_pinned, cm.is_archived, cm.last_read_at
       FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
       WHERE cm.user_id = ? AND cm.left_at IS NULL${archivedFilter}
       ORDER BY cm.is_pinned DESC, c.last_message_at DESC NULLS LAST LIMIT 200`,
    )
    .all(userId) as Record<string, unknown>[];
  return rows.map((c) => {
    const unread = d
      .prepare(
        `SELECT count(*) AS n FROM messages m WHERE m.conversation_id = ? AND m.sender_id <> ?
         AND m.is_recalled = 0 AND m.moderation_hidden = 0 AND (? IS NULL OR m.created_at > ?)`,
      )
      .get(c.id, userId, c.last_read_at, c.last_read_at) as { n: number };
    let peer: Record<string, unknown> | null = null;
    if (c.type === 'direct') {
      peer = d
        .prepare(
          `SELECT u2.id, u2.public_id, u2.username, p.display_name, p.bio
           FROM conversation_members cm2 JOIN users u2 ON u2.id = cm2.user_id
           JOIN user_profiles p ON p.user_id = cm2.user_id
           WHERE cm2.conversation_id = ? AND cm2.user_id <> ? AND cm2.left_at IS NULL LIMIT 1`,
        )
        .get(c.id, userId) as Record<string, unknown> | undefined ?? null;
    }
    return { ...c, is_archived: !!c.is_archived, unread_count: unread.n, peer };
  });
}
