import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, getCall, serializeCall, isParticipant } from '@/lib/calls';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/calls/[id] — one call record (participants only, else 403).
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    const call = getCall(id);
    if (!call) return err('通话不存在', 404, 'NOT_FOUND');
    if (!isParticipant(call, u.id)) return err('不是该通话的参与方', 403, 'NOT_PARTICIPANT');
    return json({ call: serializeCall(call, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}
