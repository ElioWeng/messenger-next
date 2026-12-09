import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, createChannel, listMyChannels, serializeChannel } from '@/lib/channels';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/channels — my channels (owned + subscribed).
export async function GET() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const channels = listMyChannels(u.id);
  return json({ channels: channels.map((c) => serializeChannel(c, u.id)) });
}

// POST /api/channels { title, description?, username?, is_public? } — create a channel.
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const c = createChannel(u.id, {
      title: body.title,
      description: body.description ?? null,
      username: body.username ?? null,
      is_public: body.is_public,
    });
    return json({ channel: serializeChannel(c, u.id) }, 201);
  } catch (e) {
    return apiErr(e);
  }
}
