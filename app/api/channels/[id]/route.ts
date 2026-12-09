import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, getChannel, updateChannel, deleteChannel, serializeChannel, canReadChannel } from '@/lib/channels';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/channels/[id] — channel detail. Owner / admins / subscribers
// only (K5: same subscription gate as posts — the title itself must not
// leak to unsubscribed users, public or private).
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const c = getChannel(id);
  if (!c) return err('频道不存在', 404, 'NOT_FOUND');
  if (!canReadChannel(id, u.id)) return err('仅订阅者可见', 403, 'NOT_SUBSCRIBER');
  return json({ channel: serializeChannel(c, u.id) });
}

// PATCH /api/channels/[id] — owner only: title / description / is_public / username.
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const c = updateChannel(id, u.id, {
      title: body.title,
      description: body.description,
      username: body.username,
      is_public: body.is_public,
    });
    return json({ channel: serializeChannel(c, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}

// DELETE /api/channels/[id] — owner only: dissolve the channel.
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    deleteChannel(id, u.id);
    return json({ ok: true });
  } catch (e) {
    return apiErr(e);
  }
}
