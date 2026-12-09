import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { json, err, requireUser } from '@/lib/http';
import { nowIso } from '@/lib/ids';


// POST /api/reports/[id]/review { action, note? }
// action: 'dismiss' | 'hide_temporarily' | 'approve_manual_review' (+ 'ban_user'/'remove_content'
// recorded only as an explicit admin decision — never automatic, never by report count).
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const action = body?.action;
  if (!['dismiss', 'hide_temporarily', 'approve_manual_review', 'ban_user', 'remove_content'].includes(action))
    return err('action 无效', 400);
  const d = getDb();
  const r = d.prepare('SELECT * FROM reports WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!r) return err('举报不存在', 404, 'NOT_FOUND');
  if (String(r.status) !== 'pending' && String(r.status) !== 'reviewing')
    return err(`该举报已处理（${r.status}）`, 409, 'ALREADY_REVIEWED');
  const now = nowIso();
  // hide_temporarily keeps the report in 'reviewing' (a hold, not a verdict);
  // dismiss -> 'rejected'; other explicit actions -> 'resolved'.
  const status = action === 'dismiss' ? 'rejected' : action === 'hide_temporarily' ? 'reviewing' : 'resolved';
  d.prepare(
    `UPDATE reports SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?, action = ?, updated_at = ? WHERE id = ?`,
  ).run(status, u.id, now, body?.note ? String(body.note).slice(0, 500) : null, action, now, id);
  // hide_temporarily: hide the target message from normal views. The row and
  // its content are NOT deleted — a later dismiss restores visibility.
  if (action === 'hide_temporarily' && r.target_type === 'message') {
    d.prepare('UPDATE messages SET moderation_hidden = 1, updated_at = ? WHERE id = ?').run(now, r.target_id);
  }
  if (action === 'dismiss' && r.target_type === 'message') {
    d.prepare('UPDATE messages SET moderation_hidden = 0, updated_at = ? WHERE id = ?').run(now, r.target_id);
  }
  audit('admin_action', u.id, { report_id: id, action, target_type: r.target_type }, 'report', id);
  return json({ ok: true, status });
}
