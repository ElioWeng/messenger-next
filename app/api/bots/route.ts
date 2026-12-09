import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, createBot, listBots, serializeBot } from '@/lib/bots';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/bots — 我创建的 Bot 列表。
export async function GET() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  try {
    const bots = listBots(u.id);
    return json({ bots: bots.map((b) => serializeBot(b, u.id)) });
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/bots { username, description? } — 创建 Bot（需邮箱已验证）。
// token 只在本次响应里返回一次，之后不再可查。
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const { bot, token } = createBot(u.id, { username: body.username, description: body.description ?? null });
    return json({ bot: serializeBot(bot, u.id), token, token_shown_once: true }, 201);
  } catch (e) {
    return apiErr(e);
  }
}
