import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { resolveFriendRequestStatus } from '@/lib/rules';
import { json, requireUser } from '@/lib/http';
import { nowIso } from '@/lib/ids';


// GET /api/friends/requests?dir=incoming|outgoing — pending requests.
// Expiry is resolved on read (30-day rule) and persisted when found expired.
export async function GET(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const dir = req.nextUrl.searchParams.get('dir') || 'incoming';
  const d = getDb();
  const now = Date.now();
  const col = dir === 'outgoing' ? 'requester_id' : 'addressee_id';
  const otherCol = dir === 'outgoing' ? 'addressee_id' : 'requester_id';
  const rows = d
    .prepare(
      `SELECT fr.*, u2.public_id, u2.username, p.display_name
       FROM friend_requests fr
       JOIN users u2 ON u2.id = fr.${otherCol}
       JOIN user_profiles p ON p.user_id = fr.${otherCol}
       WHERE fr.${col} = ? ORDER BY fr.created_at DESC LIMIT 100`,
    )
    .all(u.id) as Record<string, unknown>[];
  const out = rows.map((r) => {
    const resolved = resolveFriendRequestStatus(
      String(r.status) as 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired',
      new Date(String(r.created_at)).getTime(),
      now,
    );
    if (resolved !== r.status) {
      d.prepare("UPDATE friend_requests SET status = ?, updated_at = ? WHERE id = ?").run(resolved, nowIso(), r.id);
      r.status = resolved;
    }
    return r;
  });
  return json({ requests: out });
}
