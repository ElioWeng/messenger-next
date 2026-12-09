import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, listJoinRequests, decideJoinRequest } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

type Ctx = { params: Promise<{ id: string }> };

// GET /api/groups/[id]/join-requests — pending + decided requests (admin only).
export async function GET(_req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    return json({ requests: listJoinRequests(id, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/groups/[id]/join-requests { request_id, action: 'approve' | 'reject' }
// — admin decides one request (approve adds the member, subject to the 200 cap).
export async function POST(req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || !body.request_id || (body.action !== 'approve' && body.action !== 'reject'))
    return err('request_id 与 action（approve/reject）必填', 400);
  try {
    return json(decideJoinRequest(id, u.id, String(body.request_id), body.action));
  } catch (e) {
    return apiErr(e);
  }
}
