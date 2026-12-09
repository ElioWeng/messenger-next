import { NextRequest } from 'next/server';
import { json, requireUser } from '@/lib/http';
import { ApiError, toggleArchive } from '@/lib/channels';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return { error: e.message, code: e.code, status: e.status };
  throw e;
}

// POST /api/conversations/[id]/archive — toggle archive (archived chats
// leave the main list; the list route filters them — see Phase 1B report).
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    return json(toggleArchive(id, u.id));
  } catch (e) {
    const r = apiErr(e);
    return json({ error: r.error, code: r.code }, r.status);
  }
}
