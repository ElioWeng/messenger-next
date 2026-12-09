import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, sendStickerMessage } from '@/lib/stickers';
import { assertNotGroupMuted } from '@/lib/groups';
import { serializeMessage, type MessageRow } from '@/lib/chat';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// POST /api/stickers/send { conversation_id, sticker_id, client_message_id? }
// — 发送贴纸消息（type='sticker'，sticker_id 落库）。发送者须是会话成员
// 且已安装该贴纸所在的包。任务 §4 未单列本路由，面板与 E2E 发送贴纸需
// 要一个落点而现有 /api/conversations/[id]/messages 不归本阶段所有，
// 故新增本路由（见 STICKERS_REPORT.md）。
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  const conversationId = String(body.conversation_id ?? '');
  const stickerId = String(body.sticker_id ?? '');
  if (!conversationId || !stickerId) return err('缺少 conversation_id 或 sticker_id', 400);
  try {
    // Group mute enforcement (server-side), same rule as text messages.
    assertNotGroupMuted(conversationId, u.id);
    const { message, deduped } = sendStickerMessage({
      conversationId,
      senderId: u.id,
      stickerId,
      clientMessageId: body.client_message_id ? String(body.client_message_id) : undefined,
    });
    return json({ message: serializeMessage(message as unknown as MessageRow, u.id), deduped }, 201);
  } catch (e) {
    return apiErr(e);
  }
}
