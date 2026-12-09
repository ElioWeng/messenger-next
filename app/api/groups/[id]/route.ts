import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, getGroup, serializeGroup, updateGroup, deleteGroup } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

type Ctx = { params: Promise<{ id: string }> };

// GET /api/groups/[id] — group detail (members only, else 403).
export async function GET(_req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    const g = getGroup(id);
    if (!g) return err('群组不存在', 404, 'NOT_FOUND');
    const view = serializeGroup(g, u.id);
    if (!view.is_member) return err('不是该群成员', 403, 'NOT_MEMBER');
    return json({ group: view });
  } catch (e) {
    return apiErr(e);
  }
}

// PATCH /api/groups/[id] { title?, description?, slow_mode_seconds?, join_approval? } — owner/admin only.
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const g = updateGroup(id, u.id, {
      title: body.title,
      description: body.description,
      slow_mode_seconds: body.slow_mode_seconds,
      join_approval: body.join_approval,
    });
    return json({ group: serializeGroup(g, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}

// DELETE /api/groups/[id] — dissolve (owner only).
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    deleteGroup(id, u.id);
    return json({ deleted: true });
  } catch (e) {
    return apiErr(e);
  }
}
