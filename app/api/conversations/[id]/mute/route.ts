import { NextRequest } from 'next/server';
import { json, requireUser } from '@/lib/http';
import { ApiError, toggleMute } from '@/lib/channels';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return { error: e.message, code: e.code, status: e.status };
  throw e;
}

// POST /api/conversations/[id]/mute — toggle mute.
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    return json(toggleMute(id, u.id));
  } catch (e) {
    const r = apiErr(e);
    return json({ error: r.error, code: r.code }, r.status);
  }
}
