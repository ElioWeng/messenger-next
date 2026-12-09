import { NextRequest } from 'next/server';
import { json, requireUser } from '@/lib/http';
import { ApiError, acceptCall, serializeCall } from '@/lib/calls';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return json({ error: e.message, code: e.code }, e.status);
  throw e;
}

// POST /api/calls/[id]/accept — callee only, ringing -> ongoing.
// The server.js poller fans the change out as 'call.accept'; the caller
// then starts the WebRTC offer (see src/lib/signaling.ts SIGNAL_FLOW_DOC).
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    const call = acceptCall(id, u.id);
    return json({ call: serializeCall(call, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}
