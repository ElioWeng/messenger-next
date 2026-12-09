import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { isMember, sendMessage, serializeMessage, type MessageRow } from '@/lib/chat';
import { assertNotGroupMuted, ApiError } from '@/lib/groups';
import { isBlockedBetween } from '@/lib/users';
import { json, err, requireUser } from '@/lib/http';
import { uuidv7 } from '@/lib/ids';


// GET /api/conversations/[id]/messages?before=<created_at>&before_id=<id>&limit=50 — cursor paging, no OFFSET.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  if (!isMember(id, u.id)) return err('不是该会话成员', 403, 'NOT_MEMBER');
  const d = getDb();
  // B-5: limit 非数字时 Number() 得 NaN，Math.min(50, NaN) 会得 NaN → LIMIT NaN；
  // 先钳制为有限值再取范围。
  const rawLimit = Number(req.nextUrl.searchParams.get('limit') || 50);
  const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 50;
  const before = req.nextUrl.searchParams.get('before');
  const beforeId = req.nextUrl.searchParams.get('before_id');
  // B-3: 游标改 (created_at, id) 二元比较——同毫秒内多条消息不再被跳过。
  // before_id 缺省时退化为严格 created_at < before（与旧行为一致）。
  const rows = (
    before
      ? beforeId
        ? d.prepare(
            `SELECT * FROM messages WHERE conversation_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?`,
          ).all(id, before, before, beforeId, limit)
        : d.prepare(
            `SELECT * FROM messages WHERE conversation_id = ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT ?`,
          ).all(id, before, limit)
      : d.prepare(
          `SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
        ).all(id, limit)
  ) as MessageRow[];
  const visible = rows.filter((m) => !(m.is_deleted_for_sender && m.sender_id === u.id));
  return json({ messages: visible.reverse().map((m) => serializeMessage(m, u.id)) });
}

// POST /api/conversations/[id]/messages — Route A 简化版：仅发送文字消息。
// Body: { client_message_id, type: 'text', body?, reply_to_message_id?, forwarded_from_message_id? }
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  if (!isMember(id, u.id)) return err('不是该会话成员', 403, 'NOT_MEMBER');
  // Group mute enforcement (server-side): a muted group member's sends are
  // rejected 403 GROUP_MUTED, whichever client they use.
  try {
    assertNotGroupMuted(id, u.id);
  } catch (e) {
    if (e instanceof ApiError) return err(e.message, e.status, e.code);
    throw e;
  }
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  const type = body.type || 'text';
  // Route A: 简化版仅支持文字消息；图片/语音/视频/文件入口已隐藏，
  // 服务端同样拒绝（上传接口也被 proxy 拦截）。
  if (type !== 'text') return err('简化版仅支持文字消息', 400, 'FEATURE_DISABLED');
  const clientMessageId = String(body.client_message_id || uuidv7());
  let msgBody = String(body.body ?? '');
  if (!msgBody.trim()) return err('消息内容为空', 400);
  if (msgBody.length > 8000) return err('单条文字消息最多 8000 字符', 400, 'TOO_LONG');
  // Block check: if the peer blocked me (or I blocked them), the send is
  // accepted-looking but dropped — Phase 0 §2.2.1 anti-probing rule.
  // Here we enforce it strictly: blocked sends are rejected with a generic error.
  const d = getDb();
  const peer = d
    .prepare(
      `SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ? AND left_at IS NULL LIMIT 1`,
    )
    .get(id, u.id) as { user_id: string } | undefined;
  if (peer && isBlockedBetween(u.id, peer.user_id)) {
    return err('消息发送失败', 403, 'BLOCKED');
  }
  if (body.reply_to_message_id) {
    const target = d
      .prepare('SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?')
      .get(String(body.reply_to_message_id), id);
    if (!target) return err('被引用的消息不存在', 400, 'REPLY_NOT_FOUND');
  }
  const { message, deduped } = sendMessage({
    conversationId: id,
    senderId: u.id,
    clientMessageId,
    type,
    body: msgBody,
    replyToMessageId: body.reply_to_message_id ?? null,
    forwardedFromMessageId: body.forwarded_from_message_id ?? null,
    forwardedFromUserId: body.forwarded_from_user_id ?? null,
    attachmentId: body.attachment_id ?? null,
  });
  audit('message_send', u.id, { conversation_id: id, deduped }, 'message', message.id);
  return json({ message: serializeMessage(message, u.id), deduped }, deduped ? 200 : 201);
}
