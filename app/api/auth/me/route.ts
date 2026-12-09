import { getDb } from '@/lib/db';
import { currentUser, json, err } from '@/lib/http';


export async function GET() {
  const u = await currentUser();
  if (!u) return err('未登录', 401, 'UNAUTHORIZED');
  const d = getDb();
  const profile = d.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(u.id) as Record<string, unknown>;
  const sessions = d
    .prepare(`SELECT id, device_id, last_active_at, created_at FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > datetime('now') ORDER BY last_active_at DESC`)
    .all(u.id);
  return json({
    user: { ...u, display_name: profile?.display_name ?? u.display_name, bio: profile?.bio ?? null, region: profile?.region ?? null },
    profile,
    sessions,
  });
}
