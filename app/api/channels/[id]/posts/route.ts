import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import {
  ApiError,
  getChannel,
  canReadChannel,
  isChannelAdmin,
  postToChannel,
  listChannelPosts,
  serializeChannelPost,
  recordChannelView,
} from '@/lib/channels';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/channels/[id]/posts?before=&limit= — post list (cursor paging).
// Reading a post counts one view per user per 24h (author's own reads
// excluded); re-reads inside the window do not inflate the count.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const c = getChannel(id);
  if (!c) return err('频道不存在', 404, 'NOT_FOUND');
  if (!canReadChannel(id, u.id)) return err('仅订阅者可见', 403, 'NOT_SUBSCRIBER');
  try {
    const before = req.nextUrl.searchParams.get('before');
    const limit = Number(req.nextUrl.searchParams.get('limit') || 50);
    const rows = listChannelPosts(id, { before, limit });
    const posts = rows.reverse().map((m) => {
      const v = recordChannelView(m.id, u.id);
      return serializeChannelPost({ ...m, view_count: v.view_count }, u.id, c.title);
    });
    return json({ channel_id: id, posts });
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/channels/[id]/posts { client_message_id?, body } — owner/admin
// only. The post is attributed to the channel name, not the person.
// Persist-first: the server.js 500ms poller then broadcasts it as
// 'message.new' to the channel conversation.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const c = getChannel(id);
  if (!c) return err('频道不存在', 404, 'NOT_FOUND');
  if (!isChannelAdmin(id, u.id)) return err('仅频道管理员可发帖', 403, 'NOT_CHANNEL_ADMIN');
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const { message, deduped } = postToChannel(id, u.id, {
      client_message_id: body.client_message_id,
      body: body.body,
    });
    return json({ post: serializeChannelPost(message, u.id, c.title), deduped }, deduped ? 200 : 201);
  } catch (e) {
    return apiErr(e);
  }
}
