import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, getBot, handleBotMessage, handleCallbackQuery } from '@/lib/bots';
import { serializeMessage, type MessageRow } from '@/lib/chat';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// POST /api/bots/[id]/webhook — 本地 Mock 应答入口（不接真实公网 Webhook）。
// 仅 Bot 所有者可调用（Mock 演示用）。请求体二选一：
//   { conversation_id, text, user_id? } — 模拟用户在会话里发给 Bot 的文本；
//   { conversation_id, callback_query: { data }, user_id? } — 模拟内联按钮回调。
// Bot 只在请求者已是成员的会话内应答；user_id 须为调用者本人（防冒充他人触发 Bot）。
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  const conversationId = String(body.conversation_id ?? '');
  if (!conversationId) return err('缺少 conversation_id', 400);
  if (body.user_id && String(body.user_id) !== u.id) return err('user_id 须为调用者本人', 403, 'FORBIDDEN');
  try {
    const bot = getBot(id);
    if (!bot) return err('Bot 不存在', 404, 'NOT_FOUND');
    if (bot.owner_id !== u.id) return err('仅 Bot 所有者可调用 Mock webhook', 403, 'FORBIDDEN');
    let reply;
    if (body.callback_query?.data) {
      reply = handleCallbackQuery({ botId: id, conversationId, senderId: u.id, callbackData: body.callback_query.data });
    } else if (typeof body.text === 'string') {
      reply = handleBotMessage({ botId: id, conversationId, senderId: u.id, text: body.text });
    } else {
      return err('缺少 text 或 callback_query.data', 400);
    }
    return json({
      ok: true,
      mock: true,
      replied: reply.replied,
      text: reply.text,
      inline_keyboard: reply.inline_keyboard ?? null,
      message: reply.message ? serializeMessage(reply.message as unknown as MessageRow, u.id) : null,
    });
  } catch (e) {
    return apiErr(e);
  }
}
