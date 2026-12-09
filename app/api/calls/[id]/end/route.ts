import { NextRequest } from 'next/server';
import { json, requireUser } from '@/lib/http';
import { ApiError, endCall, serializeCall } from '@/lib/calls';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return json({ error: e.message, code: e.code }, e.status);
  throw e;
}

// POST /api/calls/[id]/end — hang up (either participant).
// ongoing -> ended (+ duration_seconds); ringing + caller -> ended
// (cancel, duration 0); ringing + callee -> declined (same as decline).
// Already terminal: idempotent, returns the stored row.
// The server.js poller fans the change out as 'call.end' / 'call.decline'.
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    const call = endCall(id, u.id);
    return json({ call: serializeCall(call, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}
