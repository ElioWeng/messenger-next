// Product rules — Phase 0 confirmed values (SYSTEM_ARCHITECTURE §9 #8):
// edit 15 min, recall 2 min, group max 200, friend request 30 days expiry,
// Messenger ID change at most once per 30 days.
// Pure functions so Vitest can cover them without a DB.
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
export const RECALL_WINDOW_MS = 2 * 60 * 1000;
export const GROUP_MAX_MEMBERS = 200;
export const FRIEND_REQUEST_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MESSENGER_ID_CHANGE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

export type RuleResult = { ok: true } | { ok: false; reason: string; code: string };

export function canEditMessage(
  sentAtMs: number,
  nowMs: number = Date.now(),
): RuleResult {
  if (nowMs - sentAtMs > EDIT_WINDOW_MS)
    return { ok: false, reason: '消息发送超过 15 分钟，不可编辑', code: 'EDIT_WINDOW_EXPIRED' };
  if (nowMs < sentAtMs)
    return { ok: false, reason: '发送时间异常', code: 'EDIT_TIME_INVALID' };
  return { ok: true };
}

export function canRecallMessage(
  sentAtMs: number,
  nowMs: number = Date.now(),
): RuleResult {
  if (nowMs - sentAtMs > RECALL_WINDOW_MS)
    return { ok: false, reason: '消息发送超过 2 分钟，不可撤回', code: 'RECALL_WINDOW_EXPIRED' };
  if (nowMs < sentAtMs)
    return { ok: false, reason: '发送时间异常', code: 'RECALL_TIME_INVALID' };
  return { ok: true };
}

export function canAddGroupMember(currentCount: number, adding: number = 1): RuleResult {
  if (currentCount + adding > GROUP_MAX_MEMBERS)
    return {
      ok: false,
      reason: `群组人数最多 ${GROUP_MAX_MEMBERS} 人`,
      code: 'GROUP_FULL',
    };
  return { ok: true };
}

export type FriendRequestStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired';

/** A pending request is expired when created > 30 days ago (checked on read + sweeper). */
export function isFriendRequestExpired(createdAtMs: number, nowMs: number = Date.now()): boolean {
  return nowMs - createdAtMs > FRIEND_REQUEST_TTL_MS;
}

export function resolveFriendRequestStatus(
  status: FriendRequestStatus,
  createdAtMs: number,
  nowMs: number = Date.now(),
): FriendRequestStatus {
  if (status === 'pending' && isFriendRequestExpired(createdAtMs, nowMs)) return 'expired';
  return status;
}

export function canChangeMessengerId(
  lastChangedAtMs: number | null,
  nowMs: number = Date.now(),
): RuleResult {
  if (lastChangedAtMs == null) return { ok: true };
  const elapsed = nowMs - lastChangedAtMs;
  if (elapsed < MESSENGER_ID_CHANGE_COOLDOWN_MS) {
    const daysLeft = Math.ceil(
      (MESSENGER_ID_CHANGE_COOLDOWN_MS - elapsed) / (24 * 60 * 60 * 1000),
    );
    return {
      ok: false,
      reason: `Messenger ID 每 30 天最多改一次，还需等待 ${daysLeft} 天`,
      code: 'MESSENGER_ID_COOLDOWN',
    };
  }
  return { ok: true };
}

export function isValidUsername(v: string): boolean {
  return /^[a-z0-9_.]{3,32}$/.test(v);
}

export function isValidPassword(v: string): boolean {
  // Phase 0 §0.2: >=10 chars incl. upper+lower+digit (stricter than §6's 8-char min;
  // registration follows §0.2).
  return v.length >= 10 && /[a-z]/.test(v) && /[A-Z]/.test(v) && /[0-9]/.test(v);
}
