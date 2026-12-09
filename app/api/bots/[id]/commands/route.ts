import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, getBot, listBotCommands, setBotCommands, deleteBotCommand } from '@/lib/bots';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/bots/[id]/commands — 命令列表（所有者）。
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await params;
  try {
    const b = getBot(id);
    if (!b) return err('Bot 不存在', 404, 'NOT_FOUND');
    if (b.owner_id !== u.id) return err('仅 Bot 所有者可查看', 403, 'FORBIDDEN');
    return json({ commands: listBotCommands(id) });
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/bots/[id]/commands { commands: [{ command, description }] } — 全量替换自定义命令。
// /help 与 /start 为保留命令，不可自定义（400 RESERVED…/INVALID_COMMAND）。
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.commands)) return err('commands 须为数组', 400);
  try {
    const commands = setBotCommands(id, u.id, body.commands);
    return json({ commands });
  } catch (e) {
    return apiErr(e);
  }
}

// DELETE /api/bots/[id]/commands { command } — 删除一条自定义命令（保留命令不可删）。
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body || !body.command) return err('缺少 command', 400);
  try {
    deleteBotCommand(id, u.id, body.command);
    return json({ ok: true, commands: listBotCommands(id) });
  } catch (e) {
    return apiErr(e);
  }
}
