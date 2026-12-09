import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, joinByInviteCode } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/groups/[id]/join?code=<invite_code> — join via invite code.
// Success: 201 { joined: true } (200 if already a member, deduped).
// Group full: 409 GROUP_FULL. Bad code: 404 INVALID_INVITE.
// Approval placeholder: if the group has join_approval on, the user is
// NOT added; returns 202 { pending_approval: true } (no queue in Phase 2).
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const code = req.nextUrl.searchParams.get('code') || '';
  if (!code) return err('邀请码必填', 400, 'INVALID_INVITE');
  try {
    const r = joinByInviteCode(code, u.id);
    if (r.group_id !== id) return err('邀请码与群组不匹配', 404, 'INVALID_INVITE');
    if (r.pending_approval) return json(r, 202);
    return json(r, r.deduped ? 200 : 201);
  } catch (e) {
    return apiErr(e);
  }
}
