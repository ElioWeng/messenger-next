import { NextRequest } from 'next/server';
import { json, requireUser } from '@/lib/http';
import { ApiError, togglePin } from '@/lib/channels';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return { error: e.message, code: e.code, status: e.status };
  throw e;
}

// POST /api/conversations/[id]/pin — toggle pin. Pinning enforces the
// Phase 1B cap of 5 pinned chats per user (409 PIN_LIMIT).
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    return json(togglePin(id, u.id));
  } catch (e) {
    const r = apiErr(e);
    return json({ error: r.error, code: r.code }, r.status);
  }
}
