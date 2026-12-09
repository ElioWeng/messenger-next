import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, getBot, serializeBot, updateBot, revokeBotToken } from '@/lib/bots';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/bots/[id] — Bot 详情（所有者可见全部；他人只看公开字段——本阶段仅所有者可查）。
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await params;
  try {
    const b = getBot(id);
    if (!b) return err('Bot 不存在', 404, 'NOT_FOUND');
    if (b.owner_id !== u.id) return err('仅 Bot 所有者可查看', 403, 'FORBIDDEN');
    return json({ bot: serializeBot(b, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}

// PATCH /api/bots/[id] { description?, is_active? } 或 { revoke_token: true } — 吊销 token。
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    if (body.revoke_token === true) {
      revokeBotToken(id, u.id);
      return json({ ok: true, revoked: true });
    }
    const b = updateBot(id, u.id, { description: body.description, is_active: body.is_active });
    return json({ bot: serializeBot(b, u.id) });
  } catch (e) {
    return apiErr(e);
  }
}
