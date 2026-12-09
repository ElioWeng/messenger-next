import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, createCall, listCalls, serializeCall } from '@/lib/calls';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/calls — my call history (as caller or callee), newest first.
// Optional ?conversation_id= filters to one conversation (member only).
export async function GET(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  try {
    const convId = req.nextUrl.searchParams.get('conversation_id');
    const limit = Number(req.nextUrl.searchParams.get('limit') || 50);
    if (convId) {
      const { listCallsForConversation } = await import('@/lib/calls');
      const rows = listCallsForConversation(convId, u.id, limit);
      return json({ calls: rows.map((c) => serializeCall(c, u.id)) });
    }
    const rows = listCalls(u.id, limit);
    return json({ calls: rows.map((c) => serializeCall(c, u.id)) });
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/calls { conversation_id, callee_id, type?: 'audio'|'video' }
// — start a 1v1 call. Caller must be a conversation member, the callee
// must be a member too, and both must be friends (403 otherwise); a busy
// callee/caller returns 409 CALL_BUSY. Creates the ringing row; the
// server.js poller fans it out as 'call.ring'.
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const call = createCall(u.id, {
      conversation_id: body.conversation_id,
      callee_id: body.callee_id,
      type: body.type,
    });
    return json({ call: serializeCall(call, u.id) }, 201);
  } catch (e) {
    return apiErr(e);
  }
}
