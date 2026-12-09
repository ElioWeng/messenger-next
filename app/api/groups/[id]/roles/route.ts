import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, setRole } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// POST /api/groups/[id]/roles { user_id, role: 'admin' | 'member' } — owner only.
// Promote member -> admin, demote admin -> member. Owner role cannot change.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || !body.user_id || !body.role) return err('user_id 与 role 必填', 400);
  try {
    const r = setRole(id, u.id, String(body.user_id), String(body.role));
    return json(r);
  } catch (e) {
    return apiErr(e);
  }
}
