import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { sha256, hashPassword, revokeAllSessions } from '@/lib/auth';
import { isValidPassword } from '@/lib/rules';
import { json, err } from '@/lib/http';
import { nowIso } from '@/lib/ids';


// POST { token, new_password } — single-use, 1h; revokes all sessions after reset.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const token = String(body?.token ?? '');
  const newPassword = String(body?.new_password ?? '');
  if (!token || !isValidPassword(newPassword))
    return err('密码至少 10 位，且包含大小写字母和数字', 400, 'WEAK_PASSWORD');
  const d = getDb();
  const row = d
    .prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ? AND used_at IS NULL')
    .get(sha256(token)) as Record<string, unknown> | undefined;
  if (!row) return err('重置链接无效或已使用', 400, 'TOKEN_INVALID');
  if (new Date(String(row.expires_at)).getTime() < Date.now())
    return err('重置链接已过期', 400, 'TOKEN_EXPIRED');
  const userId = String(row.user_id);
  d.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(nowIso(), row.id);
  d.prepare('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?').run(
    hashPassword(newPassword),
    nowIso(),
    userId,
  );
  revokeAllSessions(userId, 'password_change');
  audit('password_reset', userId, { action: 'completed' }, 'user', userId);
  return json({ ok: true, message: '密码已重置，请重新登录' });
}
