import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { sha256, newOpaqueToken } from '@/lib/auth';
import { sendMockMail } from '@/lib/mail';
import { uuidv7, nowIso } from '@/lib/ids';
import { json, err } from '@/lib/http';


// POST { email } — always returns the same message (no user enumeration).
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const email = String(body?.email ?? '');
  if (!email) return err('请填写邮箱', 400);
  const d = getDb();
  const user = d.prepare("SELECT * FROM users WHERE lower(email) = lower(?) AND status = 'active'").get(email) as
    | Record<string, unknown>
    | undefined;
  if (user) {
    const token = newOpaqueToken();
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    d.prepare(
      `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(uuidv7(), user.id, sha256(token), expires, nowIso());
    sendMockMail({
      to: String(user.email),
      subject: 'MESSENGER NEXT 密码重置',
      kind: 'password_reset',
      codeOrToken: token,
      body: `你的密码重置链接（本地演示用 token）：${token}，1 小时内有效，一次性使用。重置后将吊销全部会话。`,
    });
    audit('password_reset', String(user.id), { action: 'token_sent' }, 'user', String(user.id));
  }
  return json({ ok: true, message: '如果该邮箱已注册，重置邮件已发送（本地 Mock：见 data/outbox）' });
}
