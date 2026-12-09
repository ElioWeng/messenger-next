import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { getOrCreateDirect } from '@/lib/users';
import { json, err, requireUser } from '@/lib/http';
import { uuidv7, nowIso } from '@/lib/ids';


// POST /api/friends/requests/[id]/respond { action: 'accept' | 'reject' }
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const action = body?.action;
  if (action !== 'accept' && action !== 'reject') return err('action 须为 accept 或 reject', 400);
  const d = getDb();
  const fr = d.prepare('SELECT * FROM friend_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!fr) return err('好友申请不存在', 404, 'NOT_FOUND');
  if (String(fr.addressee_id) !== u.id) return err('只有被申请人可以处理该申请', 403, 'FORBIDDEN');
  if (String(fr.status) !== 'pending') return err(`该申请已处理（${fr.status}）`, 409, 'ALREADY_HANDLED');
  if (new Date(String(fr.expires_at)).getTime() < Date.now()) {
    d.prepare("UPDATE friend_requests SET status = 'expired', updated_at = ? WHERE id = ?").run(nowIso(), id);
    return err('该申请已过期（30 天）', 409, 'EXPIRED');
  }
  const now = nowIso();
  if (action === 'reject') {
    d.prepare("UPDATE friend_requests SET status = 'rejected', responded_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    return json({ ok: true, status: 'rejected' });
  }
  const tx = d.transaction(() => {
    d.prepare("UPDATE friend_requests SET status = 'accepted', responded_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    const stmt = d.prepare(
      `INSERT OR IGNORE INTO contacts (id, user_id, contact_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    );
    stmt.run(uuidv7(), fr.requester_id, fr.addressee_id, now, now);
    stmt.run(uuidv7(), fr.addressee_id, fr.requester_id, now, now);
  });
  tx();
  const conversationId = getOrCreateDirect(String(fr.requester_id), String(fr.addressee_id));
  audit('profile_update', u.id, { action: 'friend_accept', request_id: id }, 'friend_request', id);
  return json({ ok: true, status: 'accepted', conversation_id: conversationId });
}
