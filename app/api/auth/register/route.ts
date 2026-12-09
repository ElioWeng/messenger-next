import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { createUser } from '@/lib/users';
import { isValidUsername, isValidPassword } from '@/lib/rules';
import { createSession, sha256 } from '@/lib/auth';
import { sendMockMail } from '@/lib/mail';
import { uuidv7, nowIso } from '@/lib/ids';
import { json, err, setAuthCookies } from '@/lib/http';
import { randomInt } from 'node:crypto';


export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  const { email, username, password, display_name } = body as Record<string, string>;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err('邮箱格式不正确', 400, 'INVALID_EMAIL');
  if (!username || !isValidUsername(username.toLowerCase()))
    return err('用户名需为 3–32 位小写字母/数字/_/.', 400, 'INVALID_USERNAME');
  if (!password || !isValidPassword(password))
    return err('密码至少 10 位，且包含大小写字母和数字', 400, 'WEAK_PASSWORD');
  if (!display_name || display_name.length < 1 || display_name.length > 32)
    return err('昵称需为 1–32 个字符', 400, 'INVALID_DISPLAY_NAME');

  const d = getDb();
  if (d.prepare('SELECT 1 FROM users WHERE lower(email) = lower(?)').get(email))
    return err('该邮箱已注册', 409, 'EMAIL_EXISTS');
  if (d.prepare('SELECT 1 FROM users WHERE lower(username) = lower(?)').get(username))
    return err('该用户名已被占用', 409, 'USERNAME_EXISTS');

  let user: { id: string; public_id: string };
  try {
    user = createUser({ email, username, password, displayName: display_name });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '注册失败';
    if (msg.includes('UNIQUE')) return err('邮箱或用户名已被占用', 409, 'DUPLICATE');
    return err(msg, 500);
  }

  // 6-digit email verification code (10 min, max 5 attempts). Mock mail -> local outbox.
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  d.prepare(
    `INSERT INTO email_verification_codes (id, user_id, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(uuidv7(), user.id, sha256(code), expires, nowIso());
  sendMockMail({
    to: email,
    subject: 'MESSENGER NEXT 邮箱验证码',
    kind: 'email_verification',
    codeOrToken: code,
    body: `你的 MESSENGER NEXT 注册验证码是 ${code}，10 分钟内有效。如非本人操作请忽略。`,
  });
  audit('email_verify', user.id, { action: 'code_sent' }, 'user', user.id);

  const tokens = createSession(user.id, {
    ip: req.headers.get('x-forwarded-for') ?? undefined,
    userAgent: req.headers.get('user-agent') ?? undefined,
    deviceFingerprint: 'web-' + sha256(req.headers.get('user-agent') || 'unknown').slice(0, 16),
  });
  const res = json(
    {
      user: { id: user.id, public_id: user.public_id, email, username: username.toLowerCase(), display_name },
      email_verification_required: true,
      // Local demo convenience: the code is ALSO in the mock outbox file.
      // In production this field must not exist; here it is returned only so
      // the local demo can complete verification without opening files.
      verification_code_hint: '验证码已写入本地 outbox（data/outbox），演示页可查看',
    },
    201,
  );
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
  return res;
}
