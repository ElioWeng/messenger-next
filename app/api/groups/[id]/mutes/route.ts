import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, listMutes, muteMember, unmuteMember } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

type Ctx = { params: Promise<{ id: string }> };

// GET /api/groups/[id]/mutes — muted-member list (admin only).
export async function GET(_req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    return json({ mutes: listMutes(id, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/groups/[id]/mutes { user_id, duration_seconds? } — mute a member (admin only).
// duration_seconds omitted/null = indefinite; otherwise the mute auto-expires.
export async function POST(req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || !body.user_id) return err('user_id 必填', 400);
  try {
    const r = muteMember(
      id,
      u.id,
      String(body.user_id),
      body.duration_seconds === undefined || body.duration_seconds === null
        ? null
        : Number(body.duration_seconds),
    );
    return json(r);
  } catch (e) {
    return apiErr(e);
  }
}

// DELETE /api/groups/[id]/mutes { user_id } — unmute (admin only).
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || !body.user_id) return err('user_id 必填', 400);
  try {
    return json(unmuteMember(id, u.id, String(body.user_id)));
  } catch (e) {
    return apiErr(e);
  }
}
