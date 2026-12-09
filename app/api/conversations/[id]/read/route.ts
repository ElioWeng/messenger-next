import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { isMember } from '@/lib/chat';
import { json, err, requireUser } from '@/lib/http';
import { nowIso } from '@/lib/ids';


// POST /api/conversations/[id]/read — mark all messages up to now as read
// (updates conversation_members.last_read_* + message_receipts in bulk).
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  if (!isMember(id, u.id)) return err('不是该会话成员', 403, 'NOT_MEMBER');
  const d = getDb();
  const now = nowIso();
  const last = d
    .prepare('SELECT id FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
    .get(id) as { id: string } | undefined;
  d.prepare(
    `UPDATE conversation_members SET last_read_message_id = ?, last_read_at = ?, updated_at = ? WHERE conversation_id = ? AND user_id = ?`,
  ).run(last?.id ?? null, now, now, id, u.id);
  d.prepare(
    `UPDATE message_receipts SET status = 'read', read_at = ? WHERE user_id = ? AND status <> 'read'
     AND message_id IN (SELECT id FROM messages WHERE conversation_id = ?)`,
  ).run(now, u.id, id);
  return json({ ok: true });
}
