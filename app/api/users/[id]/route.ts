import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { json, err, requireUser, publicUser } from '@/lib/http';
import { canChangeMessengerId } from '@/lib/rules';
import { nowIso } from '@/lib/ids';


// GET /api/users/[id] — public profile (only public fields, never email/hash).
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  const d = getDb();
  const row = d
    .prepare(
      `SELECT u.id, u.public_id, u.username, p.display_name, p.bio, p.avatar_attachment_id, p.region, p.is_searchable
       FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ? AND u.status = 'active'`,
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return err('用户不存在', 404, 'NOT_FOUND');
  const isFriend = !!d
    .prepare('SELECT 1 FROM contacts WHERE user_id = ? AND contact_user_id = ?')
    .get(u.id, id);
  return json({ user: publicUser(row), is_friend: isFriend });
}

// PATCH /api/users/[id] — only self: display_name/bio/region/is_searchable,
// and Messenger ID (public_id) at most once per 30 days.
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await ctx.params;
  if (id !== u.id) return err('只能修改自己的资料', 403, 'FORBIDDEN');
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  const d = getDb();
  const now = nowIso();
  if (body.display_name !== undefined) {
    const v = String(body.display_name);
    if (v.length < 1 || v.length > 32) return err('昵称需为 1–32 个字符', 400);
    d.prepare('UPDATE user_profiles SET display_name = ?, updated_at = ? WHERE user_id = ?').run(v, now, id);
  }
  if (body.bio !== undefined) {
    const v = String(body.bio);
    if (v.length > 200) return err('简介最多 200 字', 400);
    d.prepare('UPDATE user_profiles SET bio = ?, updated_at = ? WHERE user_id = ?').run(v, now, id);
  }
  if (body.region !== undefined) {
    const v = String(body.region);
    // B-11: 地区最多 32 字符（与昵称一致）。
    if (v.length > 32) return err('地区最多 32 个字符', 400);
    d.prepare('UPDATE user_profiles SET region = ?, updated_at = ? WHERE user_id = ?').run(v, now, id);
  }
  if (body.is_searchable !== undefined) {
    d.prepare('UPDATE user_profiles SET is_searchable = ?, updated_at = ? WHERE user_id = ?').run(
      body.is_searchable ? 1 : 0,
      now,
      id,
    );
  }
  if (body.public_id !== undefined) {
    const v = String(body.public_id);
    if (!/^MN[0-9]{8}$/.test(v)) return err('Messenger ID 格式为 MN + 8 位数字', 400, 'INVALID_PUBLIC_ID');
    const row = d.prepare('SELECT public_id_changed_at FROM users WHERE id = ?').get(id) as {
      public_id_changed_at: string | null;
    };
    const last = row.public_id_changed_at ? new Date(row.public_id_changed_at).getTime() : null;
    const check = canChangeMessengerId(last);
    // Phase 1B (D9): rule conflicts return 409, like every other rule
    // rejection in this codebase (was 429 before 2026-11-12).
    if (!check.ok) return err(check.reason, 409, check.code);
    if (d.prepare('SELECT 1 FROM users WHERE public_id = ? AND id <> ?').get(v, id))
      return err('该 Messenger ID 已被占用', 409, 'PUBLIC_ID_TAKEN');
    d.prepare('UPDATE users SET public_id = ?, public_id_changed_at = ?, updated_at = ? WHERE id = ?').run(v, now, now, id);
  }
  audit('profile_update', id, { fields: Object.keys(body) }, 'user', id);
  return json({ ok: true });
}
