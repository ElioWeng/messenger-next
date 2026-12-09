import { describe, it, expect } from 'vitest';
import {
  canEditMessage,
  canRecallMessage,
  canAddGroupMember,
  isFriendRequestExpired,
  resolveFriendRequestStatus,
  canChangeMessengerId,
  isValidUsername,
  isValidPassword,
  EDIT_WINDOW_MS,
  RECALL_WINDOW_MS,
  GROUP_MAX_MEMBERS,
} from '../src/lib/rules';

const NOW = Date.now();

describe('编辑规则（15 分钟）', () => {
  it('发送后 14 分钟可编辑', () => {
    expect(canEditMessage(NOW - 14 * 60 * 1000, NOW).ok).toBe(true);
  });
  it('发送后 15 分钟整可编辑（边界含）', () => {
    expect(canEditMessage(NOW - EDIT_WINDOW_MS, NOW).ok).toBe(true);
  });
  it('发送后 15 分钟零 1 秒不可编辑', () => {
    const r = canEditMessage(NOW - EDIT_WINDOW_MS - 1000, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('EDIT_WINDOW_EXPIRED');
  });
  it('发送后 1 小时不可编辑', () => {
    expect(canEditMessage(NOW - 60 * 60 * 1000, NOW).ok).toBe(false);
  });
});

describe('撤回规则（2 分钟）', () => {
  it('发送后 119 秒可撤回', () => {
    expect(canRecallMessage(NOW - 119 * 1000, NOW).ok).toBe(true);
  });
  it('发送后 2 分钟整可撤回（边界含）', () => {
    expect(canRecallMessage(NOW - RECALL_WINDOW_MS, NOW).ok).toBe(true);
  });
  it('发送后 2 分钟零 1 秒不可撤回', () => {
    const r = canRecallMessage(NOW - RECALL_WINDOW_MS - 1000, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('RECALL_WINDOW_EXPIRED');
  });
});

describe('群组人数上限（200 人）', () => {
  it('199 人时加 1 人通过', () => {
    expect(canAddGroupMember(199, 1).ok).toBe(true);
  });
  it('200 人时加 1 人拒绝', () => {
    const r = canAddGroupMember(200, 1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('GROUP_FULL');
  });
  it('198 人时加 3 人拒绝（超上限）', () => {
    expect(canAddGroupMember(198, 3).ok).toBe(false);
  });
  it('上限常量为 200', () => {
    expect(GROUP_MAX_MEMBERS).toBe(200);
  });
});

describe('好友请求 30 天过期', () => {
  it('29 天未过期', () => {
    expect(isFriendRequestExpired(NOW - 29 * 24 * 3600 * 1000, NOW)).toBe(false);
  });
  it('31 天已过期', () => {
    expect(isFriendRequestExpired(NOW - 31 * 24 * 3600 * 1000, NOW)).toBe(true);
  });
  it('查询时 pending + 超期解析为 expired', () => {
    expect(resolveFriendRequestStatus('pending', NOW - 31 * 24 * 3600 * 1000, NOW)).toBe('expired');
  });
  it('已接受的请求不受过期影响', () => {
    expect(resolveFriendRequestStatus('accepted', NOW - 60 * 24 * 3600 * 1000, NOW)).toBe('accepted');
  });
});

describe('Messenger ID 每 30 天最多改一次', () => {
  it('从未改过可改', () => {
    expect(canChangeMessengerId(null, NOW).ok).toBe(true);
  });
  it('29 天前改过不可改', () => {
    const r = canChangeMessengerId(NOW - 29 * 24 * 3600 * 1000, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('MESSENGER_ID_COOLDOWN');
  });
  it('31 天前改过可改', () => {
    expect(canChangeMessengerId(NOW - 31 * 24 * 3600 * 1000, NOW).ok).toBe(true);
  });
});

describe('用户名与密码校验', () => {
  it('合法用户名通过', () => {
    expect(isValidUsername('alice_2026')).toBe(true);
  });
  it('大写/过短用户名拒绝', () => {
    expect(isValidUsername('Alice')).toBe(false);
    expect(isValidUsername('ab')).toBe(false);
  });
  it('弱密码拒绝，强密码通过', () => {
    expect(isValidPassword('password')).toBe(false);
    expect(isValidPassword('DemoPass123')).toBe(true);
    expect(isValidPassword('Short1Aa')).toBe(false);
  });
});
