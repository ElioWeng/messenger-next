import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { json, err, requireUser, publicUser } from '@/lib/http';


// GET /api/friends — my friend list (with remark + profile).
export async function GET() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const d = getDb();
  const rows = d
    .prepare(
      `SELECT c.contact_user_id AS id, c.remark, c.is_starred, c.created_at,
              u2.public_id, u2.username, p.display_name, p.bio, p.avatar_attachment_id
       FROM contacts c
       JOIN users u2 ON u2.id = c.contact_user_id
       JOIN user_profiles p ON p.user_id = c.contact_user_id
       WHERE c.user_id = ? ORDER BY c.is_starred DESC, c.created_at DESC`,
    )
    .all(u.id) as Record<string, unknown>[];
  return json({ friends: rows });
}

// POST /api/friends — send a friend request { target_id | public_id, message?, source? }
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  const d = getDb();
  let targetId: string | null = null;
  if (body.target_id) targetId = String(body.target_id);
  else if (body.public_id) {
    const row = d.prepare('SELECT id FROM users WHERE public_id = ?').get(String(body.public_id)) as
      | { id: string }
      | undefined;
    targetId = row?.id ?? null;
  }
  if (!targetId) return err('目标用户不存在', 404, 'TARGET_NOT_FOUND');
  if (targetId === u.id) return err('不能添加自己为好友', 400, 'SELF_REQUEST');
  const target = d.prepare("SELECT id, status FROM users WHERE id = ? AND status = 'active'").get(targetId) as
    | { id: string; status: string }
    | undefined;
  if (!target) return err('目标用户不存在或未激活', 404, 'TARGET_NOT_FOUND');
  if (d.prepare('SELECT 1 FROM contacts WHERE user_id = ? AND contact_user_id = ?').get(u.id, targetId))
    return err('对方已经是你的好友', 409, 'ALREADY_FRIENDS');
  if (
    d.prepare('SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)')
      .get(u.id, targetId, targetId, u.id)
  )
    return err('无法发送好友申请', 403, 'BLOCKED');
  const allow = d.prepare('SELECT allow_friend_request FROM user_profiles WHERE user_id = ?').get(targetId) as {
    allow_friend_request: number;
  };
  if (allow && !allow.allow_friend_request) return err('对方不接受好友申请', 403, 'REQUESTS_CLOSED');
  const existing = d
    .prepare(
      `SELECT id, requester_id FROM friend_requests
       WHERE ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)) AND status = 'pending'`,
    )
    .get(u.id, targetId, targetId, u.id) as { id: string; requester_id: string } | undefined;
  // B-8: 双向都查——对方已向我发过申请时不再建一条反向申请，让我去处理那条。
  if (existing) {
    return err(
      existing.requester_id === u.id
        ? '已发送过好友申请，请等待对方处理'
        : '对方已向你发送过好友申请，请先处理那条申请',
      409,
      'ALREADY_PENDING',
    );
  }
  const message = body.message ? String(body.message).slice(0, 100) : null;
  const { uuidv7, nowIso } = await import('@/lib/ids');
  const { FRIEND_REQUEST_TTL_MS } = await import('@/lib/rules');
  const id = uuidv7();
  const now = nowIso();
  d.prepare(
    `INSERT INTO friend_requests (id, requester_id, addressee_id, status, message, source, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
  ).run(
    id,
    u.id,
    targetId,
    message,
    ['search', 'qr_code', 'group', 'channel', 'contact_import', 'unknown'].includes(body.source) ? body.source : 'search',
    new Date(Date.now() + FRIEND_REQUEST_TTL_MS).toISOString(),
    now,
    now,
  );
  return json({ ok: true, request_id: id }, 201);
}
