// Security helpers — Phase 1B (local only).
// Pure TypeScript, no Node APIs, so it can be imported both by the Next.js
// proxy (Edge/Node runtime) and by Vitest. State is an in-memory Map:
// single-process local deployment only — it does NOT survive a restart and
// does NOT share across instances. That is acceptable for the local MVP and
// is documented in SECURITY_FIXES_REPORT.md (Phase 1B report dir).
//
// No E2EE is claimed anywhere here. No virus scanning is done here.

export interface RateLimitBucket {
  id: string;
  limit: number;
  windowMs: number;
}

/**
 * Per-endpoint buckets (Phase 1B thresholds).
 * Rationale: generous enough that normal use never trips them; tight enough
 * to blunt credential stuffing / spam. Login is additionally protected by
 * the existing per-account lockout (5 failed attempts -> 15 min lock,
 * src/lib/auth.ts MAX_FAILED_LOGINS / LOCK_MINUTES).
 */
export const RATE_LIMIT_BUCKETS: RateLimitBucket[] = [
  { id: 'auth:login', limit: 10, windowMs: 10 * 60 * 1000 },
  { id: 'auth:register', limit: 5, windowMs: 60 * 60 * 1000 },
  { id: 'auth:verify-email', limit: 10, windowMs: 10 * 60 * 1000 },
  { id: 'auth:password', limit: 5, windowMs: 60 * 60 * 1000 }, // forgot/reset-password
  { id: 'auth:session', limit: 30, windowMs: 10 * 60 * 1000 }, // refresh/logout
  { id: 'write:messages', limit: 60, windowMs: 60 * 1000 }, // send message / min
  { id: 'write:upload', limit: 20, windowMs: 10 * 60 * 1000 },
  { id: 'write:api', limit: 120, windowMs: 60 * 1000 }, // other mutating /api calls
];

const BUCKET_BY_ID = new Map(RATE_LIMIT_BUCKETS.map((b) => [b.id, b]));

/**
 * Pick the bucket for a mutating API request. Returns null for paths that
 * are not rate-limited (GETs, non-/api paths — callers only invoke this for
 * mutating /api requests anyway).
 */
export function bucketFor(pathname: string, method: string): RateLimitBucket | null {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  if (!pathname.startsWith('/api/')) return null;
  if (pathname === '/api/auth/login') return BUCKET_BY_ID.get('auth:login')!;
  if (pathname === '/api/auth/register') return BUCKET_BY_ID.get('auth:register')!;
  if (pathname === '/api/auth/verify-email') return BUCKET_BY_ID.get('auth:verify-email')!;
  if (pathname === '/api/auth/forgot-password' || pathname === '/api/auth/reset-password')
    return BUCKET_BY_ID.get('auth:password')!;
  if (pathname === '/api/auth/refresh' || pathname === '/api/auth/logout')
    return BUCKET_BY_ID.get('auth:session')!;
  if (pathname === '/api/upload') return BUCKET_BY_ID.get('write:upload')!;
  // POST /api/conversations/:id/messages (send). Reads are GET and exempt.
  if (/^\/api\/conversations\/[^/]+\/messages$/.test(pathname))
    return BUCKET_BY_ID.get('write:messages')!;
  return BUCKET_BY_ID.get('write:api')!;
}

// ---------------------------------------------------------------------------
// In-memory fixed-window rate limiter.
// ---------------------------------------------------------------------------

const hits = new Map<string, number[]>(); // key -> request timestamps (ms)

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds the client should wait before retrying (0 when allowed). */
  retryAfterSeconds: number;
  remaining: number;
}

/**
 * Fixed-window check. `nowMs` is injectable so tests can simulate the
 * window expiring (recovery) without waiting in real time.
 */
export function checkRateLimit(
  key: string,
  bucket: RateLimitBucket,
  nowMs: number = Date.now(),
): RateLimitResult {
  const windowStart = nowMs - bucket.windowMs;
  let arr = hits.get(key);
  if (!arr) {
    arr = [];
    hits.set(key, arr);
  }
  // Drop timestamps outside the window (in place, keeps the array bounded).
  let keep = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i] > windowStart) arr[keep++] = arr[i];
  arr.length = keep;
  if (arr.length >= bucket.limit) {
    const oldest = arr[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + bucket.windowMs - nowMs) / 1000));
    return { allowed: false, retryAfterSeconds, remaining: 0 };
  }
  arr.push(nowMs);
  // Bound total memory: drop the oldest key-set if it grows without bound.
  if (hits.size > 10000) {
    const first = hits.keys().next().value;
    if (first !== undefined) hits.delete(first);
  }
  return { allowed: true, retryAfterSeconds: 0, remaining: bucket.limit - arr.length };
}

/** Test helper: clear all recorded hits. */
export function resetRateLimits(): void {
  hits.clear();
}

// ---------------------------------------------------------------------------
// CSRF: Origin / Referer check for cookie-authenticated mutating API calls.
// ---------------------------------------------------------------------------

export interface CsrfCheckResult {
  ok: boolean;
  reason?: string;
}

/**
 * Choice (Phase 1B): Origin/Referer validation, NOT a synchronizer CSRF
 * token. Reasons: (1) all legitimate clients are same-origin pages of this
 * app — no cross-origin client needs to POST; (2) session cookies are
 * already SameSite=Lax (src/lib/http.ts setAuthCookies), so this check is a
 * second layer, not the only one; (3) a token would require plumbing a
 * per-session secret through every form/fetch call site, which is out of
 * scope for the local MVP. Residual risk (documented in the Phase 1B
 * security report): requests with NO Origin/Referer header at all are
 * allowed, because non-browser clients (curl, tests) send none; a plain
 * browser cross-site form POST always sends Origin in modern browsers, so
 * real browser CSRF is still blocked.
 */
export function checkCsrfOrigin(
  origin: string | null,
  referer: string | null,
  requestOrigin: string,
): CsrfCheckResult {
  const header = origin ?? referer;
  if (header == null || header === '') {
    // No Origin/Referer: non-browser client (curl, tests). Allowed.
    return { ok: true };
  }
  if (header === 'null') {
    // Opaque origin (sandboxed iframe). Never same-origin: reject.
    return { ok: false, reason: '跨站请求已被拦截（Origin 为 null）' };
  }
  let headerOrigin: string;
  try {
    headerOrigin = new URL(header).origin;
  } catch {
    return { ok: false, reason: '跨站请求已被拦截（Origin 无效）' };
  }
  if (headerOrigin !== requestOrigin) {
    return { ok: false, reason: '跨站请求已被拦截（Origin 与本站不一致）' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Security headers (incl. CSP).
// ---------------------------------------------------------------------------

/**
 * Content-Security-Policy for Phase 1B.
 * `script-src 'self' 'unsafe-inline'` is a DELIBERATE trade-off, not an
 * oversight: the anti-flash theme script in app/layout.tsx is an inline
 * <script> with no nonce, and Next.js itself emits inline runtime scripts.
 * Removing 'unsafe-inline' would require nonce plumbing through the root
 * layout (out of scope) and would break first paint. Everything else is
 * locked down: no 'unsafe-eval', object-src 'none', frame-ancestors 'none'.
 * `connect-src` includes ws:/wss: for the local /ws channel; `media-src`
 * blob: for MediaRecorder playback; `img-src` data:/blob: for uploads.
 */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; " +
  "script-src 'self' 'unsafe-inline'; " +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; " +
  "media-src 'self' blob:; " +
  "connect-src 'self' ws: wss:; " +
  "font-src 'self'; " +
  "object-src 'none'; " +
  "base-uri 'self'; " +
  "form-action 'self'; " +
  "frame-ancestors 'none'";

export function securityHeaders(): Record<string, string> {
  return {
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    // Defense in depth alongside CSP frame-ancestors 'none'.
    'X-Frame-Options': 'DENY',
    // Microphone intentionally NOT restricted: voice messages use
    // MediaRecorder. Camera + geolocation are not used by the app.
    'Permissions-Policy': 'camera=(), geolocation=()',
  };
}
