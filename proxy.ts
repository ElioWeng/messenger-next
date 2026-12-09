// Next.js 16 "proxy" (formerly middleware) — Phase 1B security layer.
// Runs before every matched request: adds security headers (incl. CSP) to
// all responses, enforces CSRF Origin/Referer checks + in-memory rate
// limits on mutating /api calls. Local single-process only: the rate-limit
// store lives in src/lib/security.ts (in-memory Map, no persistence).
// No E2EE claim, no virus scan here. See Phase 1B SECURITY_FIXES_REPORT.md.
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  bucketFor,
  checkCsrfOrigin,
  checkRateLimit,
  securityHeaders,
} from '@/lib/security';

function blockedJson(
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): NextResponse {
  const res = NextResponse.json(body, { status });
  for (const [k, v] of Object.entries(securityHeaders())) res.headers.set(k, v);
  for (const [k, v] of Object.entries(extraHeaders)) res.headers.set(k, v);
  return res;
}

export function proxy(req: NextRequest): NextResponse {
  const headers = securityHeaders();
  const pathname = req.nextUrl.pathname;
  const isMutatingApi =
    pathname.startsWith('/api/') &&
    (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE');

  if (isMutatingApi) {
    // Route A 简化版：写操作（POST/PUT/PATCH/DELETE）进入以下已停用
    // 功能前缀时直接 404 + FEATURE_DISABLED。只拦写操作，GET 仍可读
    // （历史数据仍可查看）；不拦 /api/conversations（会话列表与发消息
    // 走这里，listUserConversations 在 channels.ts 里但经此路由）与
    // /api/users/me/username（改名，不是频道）。
    const DISABLED_API_PREFIXES = [
      '/api/calls',
      '/api/groups',
      '/api/bots',
      '/api/channels',
      '/api/stickers',
      '/api/reports',
      '/api/folders',
      '/api/upload',
    ];
    const isDisabled = DISABLED_API_PREFIXES.some(
      (p) => pathname === p || pathname.startsWith(p + '/'),
    );
    if (isDisabled) {
      return blockedJson(404, { error: '该功能在简化版中已停用', code: 'FEATURE_DISABLED' });
    }
    // 1) CSRF: Origin/Referer must match this origin when present.
    const csrf = checkCsrfOrigin(
      req.headers.get('origin'),
      req.headers.get('referer'),
      req.nextUrl.origin,
    );
    if (!csrf.ok) {
      return blockedJson(403, { error: csrf.reason, code: 'CSRF_BLOCKED' });
    }
    // 2) Rate limit (per IP, per endpoint bucket).
    const bucket = bucketFor(pathname, req.method);
    if (bucket) {
      const forwarded = req.headers.get('x-forwarded-for');
      const ip = forwarded?.split(',')[0]?.trim() || 'unknown';
      const result = checkRateLimit(`${bucket.id}:${ip}`, bucket);
      if (!result.allowed) {
        return blockedJson(
          429,
          { error: '请求过于频繁，请稍后再试', code: 'RATE_LIMITED' },
          { 'Retry-After': String(result.retryAfterSeconds) },
        );
      }
    }
  }

  const res = NextResponse.next();
  for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  return res;
}

export const config = {
  // Skip immutable hashed build assets; everything else gets the headers.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
