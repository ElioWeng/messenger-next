// User creation / lookup service shared by the register route and the seeder.
import { getDb, audit } from './db';
import { hashPassword } from './auth';
import { uuidv7, nowIso, generatePublicId } from './ids';

export interface CreateUserInput {
  email: string;
  username: string;
  password: string;
  displayName: string;
  bio?: string;
  publicId?: string;
  verified?: boolean; // seed/demo only; real registration starts pending_verification
}

// B-4: LIKE pattern escaping — %, _ and \ in user input match literally.
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function createUser(input: CreateUserInput): { id: string; public_id: string } {
  const d = getDb();
  const now = nowIso();
  const id = uuidv7();
  let publicId = input.publicId;
  if (!publicId) {
    for (let i = 0; i < 20; i++) {
      const cand = generatePublicId();
      const hit = d.prepare('SELECT 1 FROM users WHERE public_id = ?').get(cand);
      if (!hit) {
        publicId = cand;
        break;
      }
    }
    if (!publicId) throw new Error('无法分配 Messenger ID');
  }
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO users (id, public_id, email, username, password_hash, status, email_verified_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      publicId,
      input.email.toLowerCase(),
      input.username.toLowerCase(),
      hashPassword(input.password),
      input.verified ? 'active' : 'pending_verification',
      input.verified ? now : null,
      now,
      now,
    );
    d.prepare(
      `INSERT INTO user_profiles (user_id, display_name, bio, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(id, input.displayName, input.bio ?? null, now, now);
  });
  tx();
  audit('profile_update', id, { action: 'create_user' }, 'user', id);
  return { id, public_id: publicId! };
}

export function findUserByEmail(email: string): Record<string, unknown> | undefined {
  return getDb()
    .prepare('SELECT * FROM users WHERE lower(email) = lower(?)')
    .get(email) as Record<string, unknown> | undefined;
}

export function findUserById(id: string): Record<string, unknown> | undefined {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
}

/** Direct 1v1 conversation between two users (creates if missing). */
export function getOrCreateDirect(userA: string, userB: string): string {
  const d = getDb();
  const row = d
    .prepare(
      `SELECT cm.conversation_id AS id FROM conversation_members cm
       JOIN conversations c ON c.id = cm.conversation_id AND c.type = 'direct'
       WHERE cm.user_id = ? AND cm.left_at IS NULL
       AND EXISTS (SELECT 1 FROM conversation_members cm2 WHERE cm2.conversation_id = cm.conversation_id AND cm2.user_id = ? AND cm2.left_at IS NULL)
       LIMIT 1`,
    )
    .get(userA, userB) as { id: string } | undefined;
  if (row) return row.id;
  const now = nowIso();
  const convId = uuidv7();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO conversations (id, type, created_by, created_at, updated_at) VALUES (?, 'direct', ?, ?, ?)`,
    ).run(convId, userA, now, now);
    const stmt = d.prepare(
      `INSERT INTO conversation_members (id, conversation_id, user_id, role, joined_at, created_at, updated_at) VALUES (?, ?, ?, 'member', ?, ?, ?)`,
    );
    stmt.run(uuidv7(), convId, userA, now, now, now);
    stmt.run(uuidv7(), convId, userB, now, now, now);
  });
  tx();
  return convId;
}

export function areFriends(a: string, b: string): boolean {
  const r = getDb()
    .prepare('SELECT 1 FROM contacts WHERE user_id = ? AND contact_user_id = ?')
    .get(a, b);
  return !!r;
}

export function isBlockedBetween(a: string, b: string): boolean {
  const r = getDb()
    .prepare('SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)')
    .get(a, b, b, a);
  return !!r;
}
