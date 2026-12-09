import { describe, it, expect } from 'vitest';
import { uuidv7, generatePublicId, isValidPublicId } from '../src/lib/ids';
import { hashPassword, verifyPassword, sha256, newOpaqueToken } from '../src/lib/auth';

describe('UUIDv7', () => {
  it('格式为标准 UUID 且 version=7', () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it('时间有序：后生成的更大', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a < b).toBe(true);
  });
  it('同一毫秒两次生成不重复', () => {
    expect(uuidv7(1_700_000_000_000)).not.toBe(uuidv7(1_700_000_000_000));
  });
});

describe('Messenger ID', () => {
  it('格式 MN + 8 位数字', () => {
    for (let i = 0; i < 20; i++) {
      const id = generatePublicId();
      expect(isValidPublicId(id)).toBe(true);
    }
  });
  it('非法格式拒绝', () => {
    expect(isValidPublicId('MN123')).toBe(false);
    expect(isValidPublicId('MN1234567a')).toBe(false);
    expect(isValidPublicId('mn12345678')).toBe(false);
  });
});

describe('密码哈希', () => {
  it('bcrypt 校验通过，错误密码失败', () => {
    const h = hashPassword('DemoPass123');
    expect(h).not.toBe('DemoPass123');
    expect(h.startsWith('$2')).toBe(true);
    expect(verifyPassword('DemoPass123', h)).toBe(true);
    expect(verifyPassword('WrongPass123', h)).toBe(false);
  });
  it('同一密码两次哈希不同（加盐）', () => {
    expect(hashPassword('DemoPass123')).not.toBe(hashPassword('DemoPass123'));
  });
});

describe('令牌', () => {
  it('SHA-256 哈希稳定且不可逆推原文', () => {
    const t = newOpaqueToken();
    expect(sha256(t)).toBe(sha256(t));
    expect(sha256(t)).not.toContain(t);
    expect(sha256(t).length).toBe(64);
  });
  it('两次生成的令牌不同', () => {
    expect(newOpaqueToken()).not.toBe(newOpaqueToken());
  });
});
