import { NextRequest } from 'next/server';
import { json, requireUser } from '@/lib/http';
import { ApiError, declineCall, serializeCall } from '@/lib/calls';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return json({ error: e.message, code: e.code }, e.status);
  throw e;
}

// POST /api/calls/[id]/decline — callee only, ringing -> declined.
// The server.js poller fans the change out as 'call.decline'.
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    const call = declineCall(id, u.id);
    return json({ call: serializeCall(call, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}
