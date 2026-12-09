import { cookies } from 'next/headers';
import { rotateRefreshToken } from '@/lib/auth';
import { json, err, setAuthCookies } from '@/lib/http';


export async function POST() {
  const c = await cookies();
  const refresh = c.get(process.env.REFRESH_COOKIE_NAME || 'mn_refresh')?.value;
  if (!refresh) return err('缺少 refresh token', 401, 'NO_REFRESH_TOKEN');
  const result = rotateRefreshToken(refresh);
  if (!result.ok) return err(result.reason, 401, 'REFRESH_FAILED');
  const res = json({ ok: true });
  setAuthCookies(res, result.tokens.accessToken, result.tokens.refreshToken);
  return res;
}
