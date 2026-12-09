// Shared HTTP helpers for Route Handlers (Next 16: await cookies()).
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { verifyAccessToken, type AuthedUser } from './auth';

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

export function err(message: string, status = 400, code?: string): NextResponse {
  return NextResponse.json({ error: message, code }, { status });
}

export async function currentUser(): Promise<AuthedUser | null> {
  const c = await cookies();
  const token = c.get(process.env.COOKIE_NAME || 'mn_access')?.value;
  if (!token) return null;
  return verifyAccessToken(token);
}

/** Like currentUser but also accepts pending_verification (email verify flow). */
export async function currentUserAllowPending(): Promise<AuthedUser | null> {
  const c = await cookies();
  const token = c.get(process.env.COOKIE_NAME || 'mn_access')?.value;
  if (!token) return null;
  return verifyAccessToken(token, { allowPending: true });
}

export async function requireUser(): Promise<AuthedUser | NextResponse> {
  const u = await currentUser();
  if (!u) return err('未登录', 401, 'UNAUTHORIZED');
  return u;
}

export function setAuthCookies(res: NextResponse, accessToken: string, refreshToken: string): void {
  const secure = process.env.NODE_ENV === 'production';
  res.cookies.set(process.env.COOKIE_NAME || 'mn_access', accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: 15 * 60,
  });
  res.cookies.set(process.env.REFRESH_COOKIE_NAME || 'mn_refresh', refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/api/auth/refresh',
    maxAge: 30 * 24 * 60 * 60,
  });
}

export function clearAuthCookies(res: NextResponse): void {
  res.cookies.set(process.env.COOKIE_NAME || 'mn_access', '', { httpOnly: true, path: '/', maxAge: 0 });
  res.cookies.set(process.env.REFRESH_COOKIE_NAME || 'mn_refresh', '', { httpOnly: true, path: '/api/auth/refresh', maxAge: 0 });
}

/** Public user view — never returns email/phone/hash. */
export function publicUser(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    public_id: row.public_id,
    username: row.username,
    display_name: row.display_name,
    bio: row.bio ?? null,
    avatar_attachment_id: row.avatar_attachment_id ?? null,
    region: row.region ?? null,
    is_searchable: row.is_searchable,
  };
}
