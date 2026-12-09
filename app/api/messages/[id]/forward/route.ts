import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { isMember, sendMessage, serializeMessage, type MessageRow } from '@/lib/chat';
import { json, err, requireUser } from '@/lib/http';
import { uuidv7 } from '@/lib/ids';


// POST /api/messages/[id]/forward { conversation_id } — forward to another
// conversation I'm a member of. Recalled/system messages cannot be forwarded.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const targetConv = String(body?.conversation_id ?? '');
  if (!targetConv) return err('缺少 conversation_id', 400);
  if (!isMember(targetConv, u.id)) return err('不是目标会话成员', 403, 'NOT_MEMBER');
  const d = getDb();
  const m = d.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
  if (!m) return err('消息不存在', 404, 'NOT_FOUND');
  if (m.is_recalled) return err('已撤回的消息不可转发', 409, 'RECALLED');
  if (m.type === 'system') return err('系统消息不可转发', 400);
  if (!isMember(m.conversation_id, u.id)) return err('不是原会话成员', 403, 'NOT_MEMBER');
  const { message } = sendMessage({
    conversationId: targetConv,
    senderId: u.id,
    clientMessageId: uuidv7(),
    type: m.type as 'text' | 'image' | 'video' | 'file' | 'audio',
    body: m.body ?? '',
    forwardedFromMessageId: m.id,
    forwardedFromUserId: m.sender_id,
  });
  return json({ message: serializeMessage(message, u.id) }, 201);
}
