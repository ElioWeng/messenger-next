import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { verifyPassword, createSession, sha256, MAX_FAILED_LOGINS, LOCK_MINUTES } from '@/lib/auth';
import { json, err, setAuthCookies } from '@/lib/http';
import { nowIso } from '@/lib/ids';


export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  const { email, password } = body as Record<string, string>;
  if (!email || !password) return err('邮箱或密码不正确', 400, 'INVALID_CREDENTIALS');
  const d = getDb();
  const user = d.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(email) as
    | Record<string, unknown>
    | undefined;
  // Generic message either way (no user enumeration).
  if (!user) {
    audit('login_failed', null, { reason: 'unknown_email' });
    return err('邮箱或密码不正确', 401, 'INVALID_CREDENTIALS');
  }
  if (user.locked_until && new Date(String(user.locked_until)).getTime() > Date.now()) {
    return err(`账号已锁定，请 ${LOCK_MINUTES} 分钟后再试`, 423, 'ACCOUNT_LOCKED');
  }
  if (!verifyPassword(password, String(user.password_hash))) {
    const count = Number(user.failed_login_count ?? 0) + 1;
    const locked = count >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000).toISOString() : null;
    d.prepare('UPDATE users SET failed_login_count = ?, locked_until = ? WHERE id = ?').run(
      count,
      locked,
      user.id,
    );
    audit('login_failed', String(user.id), { count });
    return err('邮箱或密码不正确', 401, 'INVALID_CREDENTIALS');
  }
  if (user.status === 'pending_verification') {
    // Allow login so the user can complete email verification (the session
    // is only usable for /api/auth/verify-email until status becomes active).
    const tokens = createSession(String(user.id), {
      ip: req.headers.get('x-forwarded-for') ?? undefined,
      userAgent: req.headers.get('user-agent') ?? undefined,
      deviceFingerprint: 'web-' + sha256(req.headers.get('user-agent') || 'unknown').slice(0, 16),
    });
    audit('login', String(user.id), { pending_verification: true });
    const res = json({
      email_verification_required: true,
      user: { id: user.id, public_id: user.public_id, email: user.email, username: user.username },
    });
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
    return res;
  }
  if (user.status !== 'active') {
    return err('账号已被停用', 403, 'ACCOUNT_NOT_ACTIVE');
  }
  d.prepare('UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(
    nowIso(),
    user.id,
  );
  const tokens = createSession(String(user.id), {
    ip: req.headers.get('x-forwarded-for') ?? undefined,
    userAgent: req.headers.get('user-agent') ?? undefined,
    deviceFingerprint: 'web-' + sha256(req.headers.get('user-agent') || 'unknown').slice(0, 16),
  });
  audit('login', String(user.id), {});
  const profile = d.prepare('SELECT display_name FROM user_profiles WHERE user_id = ?').get(user.id) as {
    display_name: string;
  };
  const res = json({
    user: {
      id: user.id,
      public_id: user.public_id,
      email: user.email,
      username: user.username,
      display_name: profile?.display_name ?? user.username,
    },
  });
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
  return res;
}
