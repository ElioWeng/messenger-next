import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { serializeMessage, type MessageRow } from '@/lib/chat';
import { canRecallMessage } from '@/lib/rules';
import { json, err, requireUser } from '@/lib/http';
import { nowIso } from '@/lib/ids';


// POST /api/messages/[id]/recall — recall own message within 2 minutes.
// Body is replaced with a recall placeholder; the row is kept for audit.
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const d = getDb();
  const m = d.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
  if (!m) return err('消息不存在', 404, 'NOT_FOUND');
  if (m.sender_id !== u.id) return err('只能撤回自己发送的消息', 403, 'FORBIDDEN');
  if (m.is_recalled) return err('该消息已被撤回', 409, 'ALREADY_RECALLED');
  const check = canRecallMessage(new Date(m.created_at).getTime());
  if (!check.ok) return err(check.reason, 409, check.code);
  const now = nowIso();
  d.prepare(
    `UPDATE messages SET is_recalled = 1, recalled_at = ?, recalled_by = ?, body = ?, updated_at = ? WHERE id = ?`,
  ).run(now, u.id, JSON.stringify({ recalled: true }), now, id);
  audit('message_recall', u.id, { message_id: id }, 'message', id);
  const updated = d.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow;
  return json({ message: serializeMessage(updated, u.id) });
}
