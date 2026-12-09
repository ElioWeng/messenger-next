import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { sha256 } from '@/lib/auth';
import { json, err, currentUserAllowPending } from '@/lib/http';
import { nowIso } from '@/lib/ids';


// POST { code } — verify the 6-digit code sent at registration (10 min, max 5 attempts).
export async function POST(req: NextRequest) {
  const u = await currentUserAllowPending();
  if (!u) return err('未登录', 401, 'UNAUTHORIZED');
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  const code = String(body?.code ?? '');
  if (!/^[0-9]{6}$/.test(code)) return err('验证码格式不正确', 400, 'INVALID_CODE');
  const d = getDb();
  const row = d
    .prepare(
      `SELECT * FROM email_verification_codes WHERE user_id = ? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    )
    .get(u.id) as Record<string, unknown> | undefined;
  if (!row) return err('验证码不存在或已使用，请重新发送', 400, 'CODE_NOT_FOUND');
  if (new Date(String(row.expires_at)).getTime() < Date.now())
    return err('验证码已过期，请重新发送', 400, 'CODE_EXPIRED');
  if (Number(row.attempts) >= 5) return err('尝试次数过多，请重新发送验证码', 429, 'TOO_MANY_ATTEMPTS');
  if (sha256(code) !== String(row.code_hash)) {
    d.prepare('UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    return err('验证码不正确', 400, 'CODE_WRONG');
  }
  d.prepare('UPDATE email_verification_codes SET used_at = ? WHERE id = ?').run(nowIso(), row.id);
  d.prepare("UPDATE users SET status = 'active', email_verified_at = ? WHERE id = ?").run(nowIso(), u.id);
  audit('email_verify', u.id, { action: 'verified' }, 'user', u.id);
  return json({ ok: true });
}
