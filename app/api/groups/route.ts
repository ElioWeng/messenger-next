import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, createGroup, listMyGroups, serializeGroup, getGroupByConversation, isGroupMember } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/groups — my groups (member of).
// GET /api/groups?conversation_id=... — the group for one conversation
// (Phase 2 integration: ChatWindow resolves groupId from conversationId).
export async function GET(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const convId = req.nextUrl.searchParams.get('conversation_id');
  if (convId) {
    const g = getGroupByConversation(convId);
    if (!g) return err('群组不存在', 404);
    if (!isGroupMember(g.id, u.id)) return err('非群成员', 403);
    return json({ group: serializeGroup(g, u.id) });
  }
  const groups = listMyGroups(u.id);
  return json({ groups: groups.map((g) => serializeGroup(g, u.id)) });
}

// POST /api/groups { title, description?, slow_mode_seconds?, join_approval?, member_ids? } — create a group.
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const g = createGroup(u.id, {
      title: body.title,
      description: body.description ?? null,
      slow_mode_seconds: body.slow_mode_seconds,
      join_approval: body.join_approval,
      member_ids: Array.isArray(body.member_ids) ? body.member_ids : undefined,
    });
    return json({ group: serializeGroup(g, u.id) }, 201);
  } catch (e) {
    return apiErr(e);
  }
}
