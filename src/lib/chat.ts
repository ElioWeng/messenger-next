// Chat service: persist-first message send + serialization.
// Invariant: INSERT into messages (with client_message_id idempotency)
// happens BEFORE any broadcast. Broadcast is done by the caller via the hub.
import { getDb, audit } from './db';
import { uuidv7, nowIso } from './ids';

export interface SendMessageInput {
  conversationId: string;
  senderId: string;
  clientMessageId: string;
  type: 'text' | 'image' | 'video' | 'file' | 'audio';
  body: string;
  replyToMessageId?: string | null;
  forwardedFromMessageId?: string | null;
  forwardedFromUserId?: string | null;
  attachmentId?: string | null;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  client_message_id: string;
  type: string;
  body: string | null;
  reply_to_message_id: string | null;
  forwarded_from_message_id: string | null;
  forwarded_from_user_id: string | null;
  is_edited: number;
  edited_at: string | null;
  edit_history: string;
  is_recalled: number;
  recalled_at: string | null;
  recalled_by: string | null;
  is_deleted_for_sender: number;
  moderation_hidden: number;
  view_count: number;
  via_bot_id: string | null;
  sticker_id: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

/** Internal recall placeholder stored in messages.body (never shown raw:
 *  the API serializes recalled messages with body null, and the Phase 1B
 *  report-snapshot trigger rewrites it to '已撤回' in target_snapshot). */
export const RECALL_PLACEHOLDER = '{"recalled":true}';

/** D8/L5 helper (also enforced by DB trigger trg_reports_snapshot_sanitize_recalled):
 *  rewrite a recalled message's placeholder body inside a report snapshot
 *  to the human-readable '已撤回' meaning. Pure function — Vitest-covered.
 *  Input/output are the JSON strings stored in reports.target_snapshot. */
export function sanitizeReportSnapshot(snapshotJson: string | null): string | null {
  if (!snapshotJson) return snapshotJson;
  try {
    const snap = JSON.parse(snapshotJson) as Record<string, unknown>;
    const msg = (snap as { message?: Record<string, unknown> }).message;
    if (msg && msg.body === RECALL_PLACEHOLDER) {
      msg.body = '已撤回';
      return JSON.stringify(snap);
    }
    return snapshotJson;
  } catch {
    return snapshotJson;
  }
}

export function isMember(conversationId: string, userId: string): boolean {
  const r = getDb()
    .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL')
    .get(conversationId, userId);
  return !!r;
}

export function conversationMembers(conversationId: string): { user_id: string }[] {
  return getDb()
    .prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND left_at IS NULL')
    .all(conversationId) as { user_id: string }[];
}

export function previewFor(type: string, body: string | null): string {
  if (type === 'image') return '[图片]';
  if (type === 'video') return '[视频]';
  if (type === 'audio') return '[语音消息]';
  if (type === 'file') return '[文件]';
  return (body || '').slice(0, 60);
}

export function sendMessage(input: SendMessageInput): { message: MessageRow; deduped: boolean } {
  const d = getDb();
  // Idempotency: same (conversation, sender, client_message_id) returns the stored row.
  const existing = d
    .prepare('SELECT * FROM messages WHERE conversation_id = ? AND sender_id = ? AND client_message_id = ?')
    .get(input.conversationId, input.senderId, input.clientMessageId) as MessageRow | undefined;
  if (existing) return { message: existing, deduped: true };

  const now = nowIso();
  const id = uuidv7();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO messages (id, conversation_id, sender_id, client_message_id, type, body, reply_to_message_id, forwarded_from_message_id, forwarded_from_user_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?)`,
    ).run(
      id,
      input.conversationId,
      input.senderId,
      input.clientMessageId,
      input.type,
      input.body,
      input.replyToMessageId ?? null,
      input.forwardedFromMessageId ?? null,
      input.forwardedFromUserId ?? null,
      now,
      now,
    );
    // Receipts: one per other member (delivered initially; read updates later).
    const members = conversationMembers(input.conversationId);
    const stmt = d.prepare(
      `INSERT INTO message_receipts (id, message_id, user_id, status, created_at, updated_at) VALUES (?, ?, ?, 'delivered', ?, ?)`,
    );
    for (const m of members) {
      if (m.user_id === input.senderId) continue;
      stmt.run(uuidv7(), id, m.user_id, now, now);
    }
    // Update conversation last-message snapshot (controlled redundancy, Phase 0 §3.7).
    d.prepare(
      `UPDATE conversations SET last_message_id = ?, last_message_at = ?, last_message_preview = ?, updated_at = ? WHERE id = ?`,
    ).run(id, now, previewFor(input.type, input.body), now, input.conversationId);
    if (input.attachmentId) {
      d.prepare('UPDATE attachments SET message_id = ? WHERE id = ?').run(id, input.attachmentId);
    }
  });
  tx();
  const message = d.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow;
  audit('message_send', input.senderId, { conversation_id: input.conversationId, type: input.type }, 'message', id);
  return { message, deduped: false };
}

export function serializeMessage(m: MessageRow, viewerId: string): Record<string, unknown> {
  const d = getDb();
  let reply: Record<string, unknown> | null = null;
  if (m.reply_to_message_id) {
    const r = d.prepare('SELECT id, sender_id, type, body, is_recalled FROM messages WHERE id = ?').get(
      m.reply_to_message_id,
    ) as { id: string; sender_id: string; type: string; body: string | null; is_recalled: number } | undefined;
    if (r) {
      reply = {
        id: r.id,
        sender_id: r.sender_id,
        type: r.type,
        body: r.is_recalled ? null : r.body,
        is_recalled: !!r.is_recalled,
      };
    }
  }
  let attachment: Record<string, unknown> | null = null;
  const att = d.prepare('SELECT * FROM attachments WHERE message_id = ? LIMIT 1').get(m.id) as
    | Record<string, unknown>
    | undefined;
  if (att) {
    attachment = {
      id: att.id,
      file_name: att.file_name,
      mime_type: att.mime_type,
      file_size_bytes: att.file_size_bytes,
      kind: att.kind,
      storage_key: att.storage_key,
      url: `/api/files/${encodeURIComponent(String(att.storage_key))}`,
      duration_ms: att.duration_ms,
    };
  }
  // Phase 2 (stickers): resolve the sticker file for sticker messages.
  // via_bot_id / sticker_id are NULL for ordinary messages.
  let sticker: Record<string, unknown> | null = null;
  if (m.sticker_id) {
    const s = d.prepare('SELECT id, file_key, emoji FROM stickers WHERE id = ?').get(m.sticker_id) as
      | { id: string; file_key: string; emoji: string | null }
      | undefined;
    if (s) sticker = { id: s.id, file_key: s.file_key, url: `/${s.file_key}`, emoji: s.emoji };
  }
  const receipts = d
    .prepare('SELECT user_id, status FROM message_receipts WHERE message_id = ?')
    .all(m.id) as { user_id: string; status: string }[];
  const other = receipts.filter((r) => r.user_id !== m.sender_id);
  const status =
    m.is_recalled ? 'recalled'
    : other.length > 0 && other.every((r) => r.status === 'read') ? 'read'
    : other.length > 0 ? 'delivered'
    : 'sent';
  return {
    id: m.id,
    conversation_id: m.conversation_id,
    sender_id: m.sender_id,
    client_message_id: m.client_message_id,
    type: m.type,
    // Recalled or moderation-hidden messages expose no body.
    body: m.is_recalled || m.moderation_hidden ? null : m.body,
    reply_to: reply,
    forwarded_from_message_id: m.forwarded_from_message_id,
    forwarded_from_user_id: m.forwarded_from_user_id,
    // L1: a recalled message never shows the "edited" mark, even for rows
    // recalled before the Phase 1B trigger/backfill existed.
    is_edited: !!m.is_edited && !m.is_recalled,
    edited_at: m.is_recalled ? null : m.edited_at,
    is_recalled: !!m.is_recalled,
    recalled_at: m.recalled_at,
    moderation_hidden: !!m.moderation_hidden,
    view_count: m.view_count ?? 0,
    via_bot_id: (m as { via_bot_id?: string | null }).via_bot_id ?? null,
    sticker_id: (m as { sticker_id?: string | null }).sticker_id ?? null,
    sticker,
    status,
    created_at: m.created_at,
    attachment,
    deleted_for_me: m.is_deleted_for_sender && m.sender_id === viewerId,
  };
}
