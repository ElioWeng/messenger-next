// Auth: bcrypt password hashing + opaque short-lived access tokens +
// rotating refresh tokens. Tokens are stored only as SHA-256 hashes
// (Phase 0 DATABASE_SCHEMA §0.3 / §3.3). No passwords/tokens in plaintext.
// Local-only: no Supabase Auth, no third-party IdP in Phase 1A.
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { uuidv7, nowIso } from './ids';

export const ACCESS_TTL_MS = 15 * 60 * 1000; // 15 min
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const MAX_SESSIONS_PER_USER = 10;
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, 12);
}

export function verifyPassword(plain: string, hash: string): boolean {
  return bcrypt.compareSync(plain, hash);
}

export function sha256(v: string): string {
  return createHash('sha256').update(v).digest('hex');
}

export function newOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  accessExpiresAt: string;
  refreshExpiresAt: string;
}

/** Create a session (device upsert + revoke oldest beyond limit). Returns raw tokens (shown once). */
export function createSession(
  userId: string,
  opts: { ip?: string; userAgent?: string; deviceFingerprint?: string; deviceName?: string } = {},
): SessionTokens {
  const d = getDb();
  const now = Date.now();
  const accessToken = newOpaqueToken();
  const refreshToken = newOpaqueToken();
  const sessionId = uuidv7();
  let deviceId: string | null = null;
  if (opts.deviceFingerprint) {
    const dev = d
      .prepare('SELECT id FROM devices WHERE user_id = ? AND device_fingerprint = ?')
      .get(userId, opts.deviceFingerprint) as { id: string } | undefined;
    if (dev) {
      deviceId = dev.id;
      d.prepare('UPDATE devices SET last_seen_at = ?, updated_at = ? WHERE id = ?').run(
        nowIso(),
        nowIso(),
        deviceId,
      );
    } else {
      deviceId = uuidv7();
      d.prepare(
        `INSERT INTO devices (id, user_id, device_fingerprint, device_name, device_type, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'web', ?, ?, ?)`,
      ).run(
        deviceId,
        userId,
        opts.deviceFingerprint,
        opts.deviceName || 'Web 浏览器',
        nowIso(),
        nowIso(),
        nowIso(),
      );
    }
  }
  // Enforce max sessions: revoke oldest active beyond limit.
  const active = d
    .prepare(
      `SELECT id FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_active_at ASC`,
    )
    .all(userId, nowIso()) as { id: string }[];
  if (active.length >= MAX_SESSIONS_PER_USER) {
    const toRevoke = active.slice(0, active.length - MAX_SESSIONS_PER_USER + 1);
    const stmt = d.prepare(`UPDATE user_sessions SET revoked_at = ?, revoked_reason = 'admin' WHERE id = ?`);
    for (const s of toRevoke) stmt.run(nowIso(), s.id);
  }
  const accessExpiresAt = new Date(now + ACCESS_TTL_MS).toISOString();
  const refreshExpiresAt = new Date(now + REFRESH_TTL_MS).toISOString();
  d.prepare(
    `INSERT INTO user_sessions (id, user_id, device_id, refresh_token_hash, access_token_hash, ip_address, user_agent, last_active_at, expires_at, access_expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sessionId,
    userId,
    deviceId,
    sha256(refreshToken),
    sha256(accessToken),
    opts.ip ?? null,
    opts.userAgent ?? null,
    nowIso(),
    refreshExpiresAt,
    accessExpiresAt,
    nowIso(),
  );
  return { accessToken, refreshToken, sessionId, accessExpiresAt, refreshExpiresAt };
}

export interface AuthedUser {
  id: string;
  public_id: string;
  email: string;
  username: string;
  status: string;
  display_name: string;
}

/** Verify an access token (opaque, hashed in DB, 15-min life via session expiry + access hash).
 *  allowPending: email verification itself must work while status is still
 *  'pending_verification' — otherwise verification would be unreachable. */
export function verifyAccessToken(token: string, opts: { allowPending?: boolean } = {}): AuthedUser | null {
  if (!token) return null;
  const d = getDb();
  const row = d
    .prepare(
      `SELECT s.id AS session_id, s.user_id, s.expires_at, s.access_expires_at, s.revoked_at, u.public_id, u.email, u.username, u.status, p.display_name
       FROM user_sessions s JOIN users u ON u.id = s.user_id
       JOIN user_profiles p ON p.user_id = u.id
       WHERE s.access_token_hash = ?`,
    )
    .get(sha256(token)) as
    | {
        session_id: string;
        user_id: string;
        expires_at: string;
        access_expires_at: string | null;
        revoked_at: string | null;
        public_id: string;
        email: string;
        username: string;
        status: string;
        display_name: string;
      }
    | undefined;
  if (!row || row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  // Route A S2: the access token itself expires after 15 minutes.
  // access_expires_at is backfilled for pre-fix rows (created_at + 15 min);
  // fall back to expires_at only when the column value is missing.
  const accessExp = row.access_expires_at
    ? new Date(row.access_expires_at).getTime()
    : new Date(row.expires_at).getTime();
  if (accessExp < Date.now()) return null;
  if (row.status !== 'active' && !(opts.allowPending && row.status === 'pending_verification')) return null;
  d.prepare('UPDATE user_sessions SET last_active_at = ? WHERE id = ?').run(nowIso(), row.session_id);
  return {
    id: row.user_id,
    public_id: row.public_id,
    email: row.email,
    username: row.username,
    status: row.status,
    display_name: row.display_name,
  };
}

/** Rotate a refresh token. Reuse of an already-rotated token => revoke ALL sessions (theft signal). */
export function rotateRefreshToken(
  refreshToken: string,
): { ok: true; tokens: SessionTokens; userId: string } | { ok: false; reason: string } {
  const d = getDb();
  const row = d
    .prepare(
      `SELECT id, user_id, expires_at, revoked_at, revoked_reason FROM user_sessions WHERE refresh_token_hash = ?`,
    )
    .get(sha256(refreshToken)) as
    | { id: string; user_id: string; expires_at: string; revoked_at: string | null; revoked_reason: string | null }
    | undefined;
  if (!row) return { ok: false, reason: 'refresh token 不存在' };
  if (row.revoked_at) {
    // Token reuse after rotation => possible theft: revoke all sessions for the user.
    d.prepare(`UPDATE user_sessions SET revoked_at = ?, revoked_reason = 'token_reuse' WHERE user_id = ? AND revoked_at IS NULL`).run(
      nowIso(),
      row.user_id,
    );
    return { ok: false, reason: 'refresh token 已被轮换后重用，全部会话已吊销' };
  }
  if (new Date(row.expires_at).getTime() < Date.now())
    return { ok: false, reason: 'refresh token 已过期' };
  d.prepare(`UPDATE user_sessions SET revoked_at = ?, revoked_reason = 'logout' WHERE id = ?`).run(
    nowIso(),
    row.id,
  );
  const tokens = createSession(row.user_id);
  return { ok: true, tokens, userId: row.user_id };
}

export function revokeSessionByAccess(token: string): boolean {
  const d = getDb();
  const r = d
    .prepare(`UPDATE user_sessions SET revoked_at = ?, revoked_reason = 'logout' WHERE access_token_hash = ? AND revoked_at IS NULL`)
    .run(nowIso(), sha256(token));
  return r.changes > 0;
}

export function revokeAllSessions(userId: string, reason = 'password_change'): void {
  getDb()
    .prepare(`UPDATE user_sessions SET revoked_at = ?, revoked_reason = ? WHERE user_id = ? AND revoked_at IS NULL`)
    .run(nowIso(), reason, userId);
}
