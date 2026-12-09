import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, deleteGroupMessage } from '@/lib/groups';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

type Ctx = { params: Promise<{ id: string; messageId: string }> };

// DELETE /api/groups/[id]/messages/[messageId] — admin deletes any message
// in the group (hard delete + snapshot rebuild; non-admin -> 403).
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id, messageId } = await ctx.params;
  try {
    return json(deleteGroupMessage(id, u.id, messageId));
  } catch (e) {
    return apiErr(e);
  }
}
