// Phase 1B security tests: rate limiter, CSRF origin check, CSP/headers,
// bucket selection. Pure-function tests with an injectable clock — no server
// needed. Live (curl) verification is recorded in SECURITY_FIXES_REPORT.md.
import { describe, it, expect, beforeEach } from 'vitest';
import {
  bucketFor,
  checkCsrfOrigin,
  checkRateLimit,
  CONTENT_SECURITY_POLICY,
  RATE_LIMIT_BUCKETS,
  resetRateLimits,
  securityHeaders,
} from '../src/lib/security';

const ORIGIN = 'http://localhost:3000';

describe('速率限制（内存固定窗口）', () => {
  beforeEach(() => resetRateLimits());

  it('桶内请求放行，remaining 递减', () => {
    const bucket = RATE_LIMIT_BUCKETS.find((b) => b.id === 'auth:login')!;
    const t0 = 1_000_000;
    const r1 = checkRateLimit('k1', bucket, t0);
    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(bucket.limit - 1);
  });

  it('达到上限后返回 429 语义（allowed=false）并给出 Retry-After', () => {
    const bucket = { id: 't', limit: 3, windowMs: 60_000 };
    const t0 = 2_000_000;
    expect(checkRateLimit('k2', bucket, t0).allowed).toBe(true);
    expect(checkRateLimit('k2', bucket, t0 + 1).allowed).toBe(true);
    expect(checkRateLimit('k2', bucket, t0 + 2).allowed).toBe(true);
    const blocked = checkRateLimit('k2', bucket, t0 + 3);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it('窗口过期后恢复（同一 key 可再次通过）', () => {
    const bucket = { id: 't', limit: 2, windowMs: 60_000 };
    const t0 = 3_000_000;
    checkRateLimit('k3', bucket, t0);
    checkRateLimit('k3', bucket, t0 + 1);
    expect(checkRateLimit('k3', bucket, t0 + 2).allowed).toBe(false);
    // Window has passed: old timestamps fall out, requests allowed again.
    const recovered = checkRateLimit('k3', bucket, t0 + 60_001);
    expect(recovered.allowed).toBe(true);
    expect(recovered.remaining).toBe(1);
  });

  it('不同 key 互不干扰', () => {
    const bucket = { id: 't', limit: 1, windowMs: 60_000 };
    expect(checkRateLimit('ip-A', bucket, 4_000_000).allowed).toBe(true);
    expect(checkRateLimit('ip-A', bucket, 4_000_001).allowed).toBe(false);
    expect(checkRateLimit('ip-B', bucket, 4_000_001).allowed).toBe(true);
  });

  it('登录桶阈值：10 次 / 10 分钟', () => {
    const bucket = bucketFor('/api/auth/login', 'POST')!;
    expect(bucket.id).toBe('auth:login');
    expect(bucket.limit).toBe(10);
    expect(bucket.windowMs).toBe(10 * 60 * 1000);
  });
});

describe('限流桶选择', () => {
  it('注册 / 校验邮箱 / 找回密码各有独立桶', () => {
    expect(bucketFor('/api/auth/register', 'POST')!.id).toBe('auth:register');
    expect(bucketFor('/api/auth/verify-email', 'POST')!.id).toBe('auth:verify-email');
    expect(bucketFor('/api/auth/forgot-password', 'POST')!.id).toBe('auth:password');
    expect(bucketFor('/api/auth/reset-password', 'POST')!.id).toBe('auth:password');
    expect(bucketFor('/api/auth/refresh', 'POST')!.id).toBe('auth:session');
  });

  it('发消息走 messages 桶（60/分钟），上传走 upload 桶', () => {
    const m = bucketFor('/api/conversations/abc-123/messages', 'POST')!;
    expect(m.id).toBe('write:messages');
    expect(m.limit).toBe(60);
    expect(bucketFor('/api/upload', 'POST')!.id).toBe('write:upload');
  });

  it('其他写接口走通用桶；GET 不限流', () => {
    expect(bucketFor('/api/reports', 'POST')!.id).toBe('write:api');
    expect(bucketFor('/api/users/x', 'PATCH')!.id).toBe('write:api');
    expect(bucketFor('/api/conversations', 'GET')).toBeNull();
    expect(bucketFor('/api/auth/login', 'GET')).toBeNull();
    expect(bucketFor('/chats', 'POST')).toBeNull();
  });
});

describe('CSRF Origin/Referer 校验', () => {
  it('同源 Origin 通过', () => {
    expect(checkCsrfOrigin(ORIGIN, null, ORIGIN).ok).toBe(true);
  });

  it('跨站 Origin 拦截', () => {
    const r = checkCsrfOrigin('https://evil.example.com', null, ORIGIN);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('跨站');
  });

  it('无 Origin 时看 Referer：同源通过、跨站拦截', () => {
    expect(checkCsrfOrigin(null, ORIGIN + '/chats', ORIGIN).ok).toBe(true);
    expect(checkCsrfOrigin(null, 'https://evil.example.com/', ORIGIN).ok).toBe(false);
  });

  it('无 Origin 且无 Referer 时放行（curl / 非浏览器客户端）', () => {
    expect(checkCsrfOrigin(null, null, ORIGIN).ok).toBe(true);
  });

  it('Origin 为 null（沙箱 opaque origin）拦截', () => {
    expect(checkCsrfOrigin('null', null, ORIGIN).ok).toBe(false);
  });

  it('无效 Origin 拦截', () => {
    expect(checkCsrfOrigin('::not-a-url::', null, ORIGIN).ok).toBe(false);
  });
});

describe('CSP 与安全头', () => {
  it('CSP：default-src self，禁止 object 与 frame，无 unsafe-eval', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-eval');
  });

  it('CSP 允许 ws/wss（本地 /ws）与 blob media（语音消息）', () => {
    expect(CONTENT_SECURITY_POLICY).toContain('ws:');
    expect(CONTENT_SECURITY_POLICY).toContain('blob:');
  });

  it('安全头包含 nosniff / Referrer-Policy / DENY', () => {
    const h = securityHeaders();
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Content-Security-Policy']).toBe(CONTENT_SECURITY_POLICY);
  });

  it('Permissions-Policy 不禁 microphone（语音消息需要）', () => {
    expect(securityHeaders()['Permissions-Policy']).not.toContain('microphone');
  });
});
