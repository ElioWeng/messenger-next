import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { json, err, requireUser } from '@/lib/http';
import { nowIso } from '@/lib/ids';


// DELETE /api/friends/[id] — remove a friend (both directions). Conversation history is kept.
// PATCH /api/friends/[id] { remark } — set a remark name (<=32 chars, only visible to me).
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const d = getDb();
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM contacts WHERE user_id = ? AND contact_user_id = ?').run(u.id, id);
    d.prepare('DELETE FROM contacts WHERE user_id = ? AND contact_user_id = ?').run(id, u.id);
  });
  tx();
  audit('profile_update', u.id, { action: 'friend_remove', contact: id }, 'user', id);
  return json({ ok: true });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body.remark !== 'string') return err('remark 必填', 400);
  if (body.remark.length > 32) return err('备注最多 32 字', 400);
  const d = getDb();
  const r = d.prepare('UPDATE contacts SET remark = ?, updated_at = ? WHERE user_id = ? AND contact_user_id = ?').run(
    body.remark,
    nowIso(),
    u.id,
    id,
  );
  if (r.changes === 0) return err('对方不是你的好友', 404, 'NOT_FRIEND');
  return json({ ok: true });
}
