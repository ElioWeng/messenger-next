import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { json, err, requireUser } from '@/lib/http';
import { uuidv7, nowIso } from '@/lib/ids';


// GET /api/blocks — my block list.
// POST /api/blocks { blocked_id, reason? } — block a user (contacts row kept, per Phase 0 §3.19).
// DELETE /api/blocks?blocked_id=... — unblock.
export async function GET() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const d = getDb();
  const rows = d
    .prepare(
      `SELECT b.blocked_id AS id, b.reason, b.created_at, u2.public_id, p.display_name
       FROM blocks b JOIN users u2 ON u2.id = b.blocked_id JOIN user_profiles p ON p.user_id = b.blocked_id
       WHERE b.blocker_id = ? ORDER BY b.created_at DESC`,
    )
    .all(u.id);
  return json({ blocks: rows });
}

export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  const blockedId = String(body?.blocked_id ?? '');
  if (!blockedId || blockedId === u.id) return err('拉黑目标无效', 400);
  const d = getDb();
  if (!d.prepare('SELECT 1 FROM users WHERE id = ?').get(blockedId)) return err('用户不存在', 404);
  d.prepare(`INSERT OR IGNORE INTO blocks (id, blocker_id, blocked_id, reason, created_at) VALUES (?, ?, ?, ?, ?)`).run(
    uuidv7(),
    u.id,
    blockedId,
    body?.reason ? String(body.reason).slice(0, 200) : null,
    nowIso(),
  );
  audit('block', u.id, { blocked_id: blockedId }, 'user', blockedId);
  return json({ ok: true }, 201);
}

export async function DELETE(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const blockedId = req.nextUrl.searchParams.get('blocked_id');
  if (!blockedId) return err('缺少 blocked_id', 400);
  getDb().prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(u.id, blockedId);
  audit('unblock', u.id, { blocked_id: blockedId }, 'user', blockedId);
  return json({ ok: true });
}
