import { cookies } from 'next/headers';
import { revokeSessionByAccess } from '@/lib/auth';
import { json, clearAuthCookies } from '@/lib/http';


export async function POST() {
  const c = await cookies();
  const token = c.get(process.env.COOKIE_NAME || 'mn_access')?.value;
  if (token) revokeSessionByAccess(token);
  const res = json({ ok: true });
  clearAuthCookies(res);
  return res;
}
