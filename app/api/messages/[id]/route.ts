import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { serializeMessage, type MessageRow } from '@/lib/chat';
import { canEditMessage } from '@/lib/rules';
import { json, err, requireUser } from '@/lib/http';
import { nowIso } from '@/lib/ids';


function loadMessage(id: string): MessageRow | undefined {
  return getDb().prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
}

// PATCH /api/messages/[id] { body } — edit own text message within 15 minutes.
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const m = loadMessage(id);
  if (!m) return err('消息不存在', 404, 'NOT_FOUND');
  if (m.sender_id !== u.id) return err('只能编辑自己发送的消息', 403, 'FORBIDDEN');
  if (m.is_recalled) return err('已撤回的消息不可编辑', 409, 'RECALLED');
  if (m.type !== 'text') return err('仅文字消息可编辑', 400, 'NOT_EDITABLE');
  const check = canEditMessage(new Date(m.created_at).getTime());
  if (!check.ok) return err(check.reason, 409, check.code);
  const body = await req.json().catch(() => null);
  const text = String(body?.body ?? '');
  if (!text.trim() || text.length > 8000) return err('编辑内容无效', 400);
  const d = getDb();
  const history = JSON.parse(m.edit_history || '[]') as unknown[];
  history.push({ body: m.body, edited_at: m.edited_at ?? m.created_at });
  const trimmed = history.slice(-10);
  const now = nowIso();
  d.prepare(
    `UPDATE messages SET body = ?, is_edited = 1, edited_at = ?, edit_history = ?, updated_at = ? WHERE id = ?`,
  ).run(text, now, JSON.stringify(trimmed), now, id);
  audit('message_edit', u.id, { message_id: id }, 'message', id);
  return json({ message: serializeMessage(loadMessage(id)!, u.id) });
}

// DELETE /api/messages/[id] — delete for self only (peer still sees it).
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const m = loadMessage(id);
  if (!m) return err('消息不存在', 404, 'NOT_FOUND');
  if (m.sender_id !== u.id) return err('只能删除自己发送的消息', 403, 'FORBIDDEN');
  getDb()
    .prepare('UPDATE messages SET is_deleted_for_sender = 1, updated_at = ? WHERE id = ?')
    .run(nowIso(), id);
  return json({ ok: true });
}
