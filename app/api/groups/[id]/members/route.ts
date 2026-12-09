import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, listGroupMembers, addMember, removeMember, requireMember } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

type Ctx = { params: Promise<{ id: string }> };

// GET /api/groups/[id]/members — member list (members only, else 403).
export async function GET(_req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    requireMember(id, u.id);
    return json({ members: listGroupMembers(id) });
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/groups/[id]/members { user_id } — add a member (admin/owner only; 200 cap -> 409 GROUP_FULL).
export async function POST(req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || !body.user_id) return err('user_id 必填', 400);
  try {
    const r = addMember(id, u.id, String(body.user_id));
    return json(r, r.deduped ? 200 : 201);
  } catch (e) {
    return apiErr(e);
  }
}

// DELETE /api/groups/[id]/members { user_id } — remove a member (admin/owner; a member may leave themself).
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || !body.user_id) return err('user_id 必填', 400);
  try {
    const r = removeMember(id, u.id, String(body.user_id));
    return json(r);
  } catch (e) {
    return apiErr(e);
  }
}
