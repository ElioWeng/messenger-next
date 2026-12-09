import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, getChannelStats } from '@/lib/channels';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/channels/[id]/stats — channel stats (admin only, 403 otherwise).
// 口径见 src/lib/channels.ts getChannelStats：订阅数实时 COUNT、帖子总数（未撤回）、
// 帖均浏览、近 7 天浏览趋势（基于 channel_post_views.viewed_at 聚合，无新表）。
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  try {
    const stats = getChannelStats(id, u.id);
    return json({ stats });
  } catch (e) {
    return apiErr(e);
  }
}
