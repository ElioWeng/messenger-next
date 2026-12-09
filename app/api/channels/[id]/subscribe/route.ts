import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, subscribeChannel, unsubscribeChannel } from '@/lib/channels';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// POST /api/channels/[id]/subscribe { muted? } — subscribe to a public channel.
// Subscribers are read-only: they are NOT conversation_members, so they
// cannot post through the generic messages route.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({})).then((b) => b ?? {});
  try {
    const r = subscribeChannel(id, u.id, { muted: !!body?.muted });
    return json({ subscribed: true, deduped: r.deduped, subscriber_count: r.subscriber_count }, r.deduped ? 200 : 201);
  } catch (e) {
    return apiErr(e);
  }
}

// DELETE /api/channels/[id]/subscribe — unsubscribe.
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    const r = unsubscribeChannel(id, u.id);
    return json({ subscribed: false, was_subscribed: r.was_subscribed, subscriber_count: r.subscriber_count });
  } catch (e) {
    return apiErr(e);
  }
}
