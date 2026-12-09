import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, rotateInviteCode, getInviteCode } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

type Ctx = { params: Promise<{ id: string }> };

// GET /api/groups/[id]/invite — current invite code/link (members only).
export async function GET(_req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    return json(getInviteCode(id, u.id));
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/groups/[id]/invite — generate / rotate the invite code (admin/owner only).
// Rotating invalidates the previous link. Local token only, no external short link.
export async function POST(_req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    return json(rotateInviteCode(id, u.id), 201);
  } catch (e) {
    return apiErr(e);
  }
}
