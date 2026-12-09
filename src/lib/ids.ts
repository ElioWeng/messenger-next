// UUIDv7 (RFC 9562): 48-bit unix-ms timestamp in high bits => time-ordered.
// Implemented locally (no extra dep); used as PK for all tables, per Phase 0
// DATABASE_SCHEMA §0.5 (PG18 native uuidv7(); here app-layer generated).
import { randomBytes } from 'node:crypto';

export function uuidv7(nowMs: number = Date.now()): string {
  // 48-bit timestamp split with plain Number arithmetic (< 2^53, exact).
  const hi = Math.floor(nowMs / 0x100000000); // top 16 bits of the 48-bit ts
  const lo = nowMs % 0x100000000; // low 32 bits
  const rand = randomBytes(10);
  const b = Buffer.alloc(16);
  b[0] = (hi >> 8) & 0xff;
  b[1] = hi & 0xff;
  b[2] = (lo >>> 24) & 0xff;
  b[3] = (lo >>> 16) & 0xff;
  b[4] = (lo >>> 8) & 0xff;
  b[5] = lo & 0xff;
  // version 7 + rand_a (12 bits)
  b[6] = 0x70 | (rand[0] & 0x0f);
  b[7] = rand[1];
  // variant 10 + rand_b (62 bits)
  b[8] = 0x80 | (rand[2] & 0x3f);
  for (let i = 0; i < 7; i++) b[9 + i] = rand[3 + i];
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** MN + 8 digits, e.g. MN04203177. Uniqueness enforced by DB UNIQUE + retry. */
export function generatePublicId(randomFn: () => number = Math.random): string {
  const n = Math.floor(randomFn() * 100_000_000);
  return 'MN' + String(n).padStart(8, '0');
}

export function isValidPublicId(v: string): boolean {
  return /^MN[0-9]{8}$/.test(v);
}
