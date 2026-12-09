import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { escapeLike } from '@/lib/users';
import { json, err, requireUser, publicUser } from '@/lib/http';


// GET /api/users/search?q=... — by Messenger ID / email (exact) / nickname (substring).
// Respects is_searchable; rate-limited client-side guidance (20/min) is enforced
// in the UI; server caps results at 20.
export async function GET(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const q = (req.nextUrl.searchParams.get('q') || '').trim();
  if (!q) return json({ users: [] });
  const d = getDb();
  // B-4: LIKE 转义——用户输入的 % / _ / \ 按字面匹配，不再当通配符。
  const like = `%${escapeLike(q)}%`;
  const rows = d
    .prepare(
      `SELECT u.id, u.public_id, u.username, p.display_name, p.bio, p.avatar_attachment_id, p.region, p.is_searchable
       FROM users u JOIN user_profiles p ON p.user_id = u.id
       WHERE u.status = 'active' AND u.deleted_at IS NULL AND p.is_searchable = 1
         AND (u.public_id = ? OR lower(u.username) = lower(?) OR lower(u.email) = lower(?) OR p.display_name LIKE ? ESCAPE '\\')
       LIMIT 20`,
    )
    .all(q, q, q, like) as Record<string, unknown>[];
  return json({ users: rows.map(publicUser) });
}
