import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, changeUsername } from '@/lib/channels';

// PATCH /api/users/me/username { username } — change my public @username.
// Rules: 3–32 chars [a-z0-9_], first char a letter, reserved names blocked,
// globally unique, at most once per 30 days. Cooldown rejections return
// 409 (NOT 429 — this is the D9 fix: rule conflicts are 409 everywhere).
export async function PATCH(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body || typeof body.username !== 'string') return err('缺少 username', 400);
  try {
    const r = changeUsername(u.id, body.username);
    return json({ ok: true, username: r.username });
  } catch (e) {
    if (e instanceof ApiError) return err(e.message, e.status, e.code);
    throw e;
  }
}
