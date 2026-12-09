// Phase 2 service layer: basic group chat (super-group foundation, ≤200).
// Local only. Conversations reuse the existing model
// (conversations type='group', kind='group'); group members are
// conversation_members rows (role mirrored) so the existing
// /api/conversations/[id]/messages route and message receipts work for
// groups without changes.
//
// Honest limits (see GROUPS_REPORT.md):
// - 200-member cap is enforced here via rules.ts canAddGroupMember()
//   (GROUP_MAX_MEMBERS = 200). 200,000-member supergroups are NOT done.
// - slow_mode_seconds is stored only; no rate limiting is enforced.
// - join_approval = 1 makes an invite-code join return "pending" (202);
//   pending requests are stored in group_join_requests; an admin
//   approves/rejects them via decideJoinRequest() (2026-11-13 fix).
// - Admin moderation (2026-11-13 fix): group admins may hard-delete any
//   message in the group (deleteGroupMessage) and mute members
//   (muteMember / unmuteMember; group_mutes). A muted member's sends are
//   rejected 403 GROUP_MUTED by assertNotGroupMuted(), enforced in the
//   messages POST route and the stickers send route (server-side, so no
//   client can bypass it by calling the API directly).
// - Group receipts are simplified: sendMessage() already creates one
//   message_receipts row per other member (status 'delivered', later
//   'read'); groupReceiptSummary() just counts those rows. There is no
//   per-member "seen by" list endpoint in Phase 2.
// - Realtime: group messages are messages in the group conversation, so
//   the existing server.js 500ms poller already fans them out as
//   'message.new'. A distinct 'group.member' event would need a
//   server.js change, which is outside Phase 2 groups ownership; it is
//   NOT emitted (same pattern as Phase 1B channels).
// - No E2EE: interface copy stays "传输加密，端到端加密建设中".

import crypto from 'node:crypto';
import { getDb, audit, type Db } from './db';
import { uuidv7, nowIso } from './ids';
import { canAddGroupMember, GROUP_MAX_MEMBERS } from './rules';
import { ApiError } from './channels';

export { ApiError };

export { GROUP_MAX_MEMBERS };

function fail(message: string, status = 400, code = 'BAD_REQUEST'): never {
  throw new ApiError(message, status, code);
}

// ---------------------------------------------------------------------------
// Schema (idempotent; mirrors db/migrations/003_groups_*.sql)
// ---------------------------------------------------------------------------
export const GROUPS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 64),
  description TEXT CHECK (description IS NULL OR length(description) <= 500),
  slow_mode_seconds INTEGER NOT NULL DEFAULT 0 CHECK (slow_mode_seconds >= 0),
  join_approval INTEGER NOT NULL DEFAULT 0,
  invite_code TEXT UNIQUE,
  invite_code_created_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS group_roles (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL,
  UNIQUE (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS groups_conversation_idx ON groups(conversation_id);
CREATE INDEX IF NOT EXISTS groups_invite_code_idx ON groups(invite_code);
CREATE INDEX IF NOT EXISTS group_roles_group_idx ON group_roles(group_id, user_id);
CREATE INDEX IF NOT EXISTS group_roles_user_idx ON group_roles(user_id, role);
-- Group moderation (2026-11-13 fix): admin delete/mute + join approvals.
CREATE TABLE IF NOT EXISTS group_mutes (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  muted_at TEXT NOT NULL,
  muted_until TEXT,
  UNIQUE (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_mutes_group_idx ON group_mutes(group_id, user_id);
CREATE TABLE IF NOT EXISTS group_join_requests (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT
);
-- At most one pending request per (group, user).
CREATE UNIQUE INDEX IF NOT EXISTS group_join_requests_pending_idx
  ON group_join_requests(group_id, user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS group_join_requests_group_idx ON group_join_requests(group_id, status);
`;

/** Idempotent application path (same role as applyPhase1BMigration in
 *  db.ts). Safe to call repeatedly; also called lazily by every public
 *  function below via ensureGroupsSchema(), so the service works on a
 *  fresh temp DB without any db.ts change. The coordinator may wire one
 *  line into getDb() — see INTEGRATION_NOTES_GROUPS.md — but it is not
 *  required for correctness. */
export function applyGroupsMigration(d: Db = getDb()): void {
  d.exec(GROUPS_SCHEMA_SQL);
}

export function ensureGroupsSchema(): void {
  applyGroupsMigration(getDb());
}

// ---------------------------------------------------------------------------
// Types + lookups
// ---------------------------------------------------------------------------
export type GroupRole = 'owner' | 'admin' | 'member';

export interface GroupRow {
  id: string;
  conversation_id: string;
  title: string;
  description: string | null;
  slow_mode_seconds: number;
  join_approval: number;
  invite_code: string | null;
  invite_code_created_at: string | null;
  created_at: string;
  updated_at: string;
}

export function getGroup(id: string): GroupRow | undefined {
  ensureGroupsSchema();
  return getDb().prepare('SELECT * FROM groups WHERE id = ?').get(id) as GroupRow | undefined;
}

export function getGroupByConversation(conversationId: string): GroupRow | undefined {
  ensureGroupsSchema();
  return getDb().prepare('SELECT * FROM groups WHERE conversation_id = ?').get(conversationId) as
    | GroupRow
    | undefined;
}

export function getGroupByInviteCode(code: string): GroupRow | undefined {
  ensureGroupsSchema();
  if (!code) return undefined;
  return getDb().prepare('SELECT * FROM groups WHERE invite_code = ?').get(code) as GroupRow | undefined;
}

export function memberCount(groupId: string): number {
  ensureGroupsSchema();
  return (
    getDb().prepare('SELECT count(*) AS n FROM group_roles WHERE group_id = ?').get(groupId) as { n: number }
  ).n;
}

export function getMemberRole(groupId: string, userId: string): GroupRole | null {
  ensureGroupsSchema();
  const r = getDb()
    .prepare('SELECT role FROM group_roles WHERE group_id = ? AND user_id = ?')
    .get(groupId, userId) as { role: GroupRole } | undefined;
  return r?.role ?? null;
}

export function isGroupMember(groupId: string, userId: string): boolean {
  return getMemberRole(groupId, userId) !== null;
}

export function isGroupAdmin(groupId: string, userId: string): boolean {
  const role = getMemberRole(groupId, userId);
  return role === 'owner' || role === 'admin';
}

export function isGroupOwner(groupId: string, userId: string): boolean {
  return getMemberRole(groupId, userId) === 'owner';
}

export function requireGroup(groupId: string): GroupRow {
  const g = getGroup(groupId);
  if (!g) fail('群组不存在', 404, 'NOT_FOUND');
  return g!;
}

export function requireMember(groupId: string, userId: string): GroupRole {
  const role = getMemberRole(groupId, userId);
  if (!role) fail('不是该群成员', 403, 'NOT_MEMBER');
  return role;
}

export function requireAdmin(groupId: string, userId: string): GroupRole {
  const role = requireMember(groupId, userId);
  if (role !== 'owner' && role !== 'admin') fail('仅群管理员可执行此操作', 403, 'NOT_GROUP_ADMIN');
  return role;
}

export function requireOwner(groupId: string, userId: string): void {
  requireGroup(groupId);
  if (!isGroupOwner(groupId, userId)) fail('仅群主可执行此操作', 403, 'NOT_GROUP_OWNER');
}

export function serializeGroup(g: GroupRow, viewerId: string): Record<string, unknown> {
  const role = getMemberRole(g.id, viewerId);
  return {
    id: g.id,
    conversation_id: g.conversation_id,
    title: g.title,
    description: g.description,
    slow_mode_seconds: g.slow_mode_seconds,
    // Placeholder field: stored + returned, no enforcement in Phase 2.
    slow_mode_enforced: false,
    join_approval: !!g.join_approval,
    // Pending join requests (admins only; 0 for everyone else).
    pending_join_requests: (role === 'owner' || role === 'admin')
      ? (getDb().prepare("SELECT count(*) AS n FROM group_join_requests WHERE group_id = ? AND status = 'pending'").get(g.id) as { n: number }).n
      : 0,
    // Join approval: with join_approval on, an invite-code join is stored
    // as a pending group_join_requests row and returns 202; an admin
    // approves/rejects it via decideJoinRequest().
    member_count: memberCount(g.id),
    max_members: GROUP_MAX_MEMBERS,
    my_role: role,
    is_member: role !== null,
    is_admin: role === 'owner' || role === 'admin',
    is_owner: role === 'owner',
    // Invite code/link is only visible to members (never to strangers).
    invite_code: role !== null ? g.invite_code : null,
    invite_link: role !== null && g.invite_code ? `/api/groups/${g.id}/join?code=${g.invite_code}` : null,
    created_at: g.created_at,
    updated_at: g.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Create / update / delete
// ---------------------------------------------------------------------------
export function createGroup(
  ownerId: string,
  input: {
    title: string;
    description?: string | null;
    slow_mode_seconds?: number;
    join_approval?: boolean;
    member_ids?: string[];
  },
): GroupRow {
  ensureGroupsSchema();
  const title = String(input.title ?? '').trim();
  if (title.length < 1 || title.length > 64) fail('群名称需为 1–64 个字符', 400, 'INVALID_TITLE');
  const description = input.description ? String(input.description).slice(0, 500) : null;
  const slowMode = input.slow_mode_seconds ?? 0;
  if (!Number.isInteger(slowMode) || slowMode < 0)
    fail('慢速模式须为大于等于 0 的整数秒数', 400, 'INVALID_SLOW_MODE');
  const d = getDb();
  const owner = d.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(ownerId);
  if (!owner) fail('用户不存在', 404, 'NOT_FOUND');
  // Dedupe initial members; the owner is always member #1.
  const wanted = [...new Set((input.member_ids ?? []).map(String).filter((id) => id && id !== ownerId))];
  const check = canAddGroupMember(1, wanted.length);
  if (!check.ok) fail(check.reason, 409, check.code);
  for (const id of wanted) {
    if (!d.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(id))
      fail(`成员不存在或未激活：${id}`, 404, 'MEMBER_NOT_FOUND');
  }
  const now = nowIso();
  const groupId = uuidv7();
  const convId = uuidv7();
  const tx = d.transaction(() => {
    d.prepare(
      `INSERT INTO conversations (id, type, kind, title, created_by, created_at, updated_at)
       VALUES (?, 'group', 'group', ?, ?, ?, ?)`,
    ).run(convId, title, ownerId, now, now);
    d.prepare(
      `INSERT INTO groups (id, conversation_id, title, description, slow_mode_seconds, join_approval, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(groupId, convId, title, description, slowMode, input.join_approval ? 1 : 0, now, now);
    // Owner row, mirrored into conversation_members (role 'owner') so the
    // existing messages route / receipts treat the group as a conversation.
    insertMemberRow(d, groupId, convId, ownerId, 'owner', ownerId, now);
    for (const id of wanted) insertMemberRow(d, groupId, convId, id, 'member', ownerId, now);
  });
  tx();
  audit('group_create', ownerId, { group_id: groupId, member_count: 1 + wanted.length }, 'group', groupId);
  return getGroup(groupId)!;
}

/** Insert one member into BOTH group_roles and conversation_members.
 *  Caller must hold the transaction. Re-joining a left member revives the
 *  conversation_members row instead of violating its UNIQUE constraint. */
function insertMemberRow(
  d: Db,
  groupId: string,
  conversationId: string,
  userId: string,
  role: GroupRole,
  grantedBy: string,
  now: string,
): void {
  d.prepare(
    `INSERT INTO group_roles (id, group_id, user_id, role, granted_by, granted_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(uuidv7(), groupId, userId, role, grantedBy, now);
  d.prepare(
    `INSERT INTO conversation_members (id, conversation_id, user_id, role, joined_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(conversation_id, user_id) DO UPDATE SET
       role = excluded.role, left_at = NULL, joined_at = excluded.joined_at,
       updated_at = excluded.updated_at`,
  ).run(uuidv7(), conversationId, userId, role, now, now, now);
}

export function updateGroup(
  groupId: string,
  userId: string,
  patch: { title?: string; description?: string | null; slow_mode_seconds?: number; join_approval?: boolean },
): GroupRow {
  const g = requireGroup(groupId);
  requireAdmin(groupId, userId);
  const d = getDb();
  const now = nowIso();
  if (patch.title !== undefined) {
    const t = String(patch.title).trim();
    if (t.length < 1 || t.length > 64) fail('群名称需为 1–64 个字符', 400, 'INVALID_TITLE');
    d.prepare('UPDATE groups SET title = ?, updated_at = ? WHERE id = ?').run(t, now, groupId);
    d.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(t, now, g.conversation_id);
  }
  if (patch.description !== undefined) {
    const desc = patch.description ? String(patch.description).slice(0, 500) : null;
    d.prepare('UPDATE groups SET description = ?, updated_at = ? WHERE id = ?').run(desc, now, groupId);
  }
  if (patch.slow_mode_seconds !== undefined) {
    if (!Number.isInteger(patch.slow_mode_seconds) || patch.slow_mode_seconds < 0)
      fail('慢速模式须为大于等于 0 的整数秒数', 400, 'INVALID_SLOW_MODE');
    // Stored only — no enforcement in Phase 2 (see header + report).
    d.prepare('UPDATE groups SET slow_mode_seconds = ?, updated_at = ? WHERE id = ?').run(
      patch.slow_mode_seconds, now, groupId,
    );
  }
  if (patch.join_approval !== undefined) {
    d.prepare('UPDATE groups SET join_approval = ?, updated_at = ? WHERE id = ?').run(
      patch.join_approval ? 1 : 0, now, groupId,
    );
  }
  audit('group_update', userId, { group_id: groupId }, 'group', groupId);
  return getGroup(groupId)!;
}

export function deleteGroup(groupId: string, userId: string): void {
  const g = requireGroup(groupId);
  requireOwner(groupId, userId);
  const d = getDb();
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM group_roles WHERE group_id = ?').run(groupId);
    d.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
    d.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(g.conversation_id);
    d.prepare('DELETE FROM conversations WHERE id = ?').run(g.conversation_id);
  });
  tx();
  audit('group_delete', userId, { group_id: groupId }, 'group', groupId);
}

export function listMyGroups(userId: string): GroupRow[] {
  ensureGroupsSchema();
  return getDb()
    .prepare(
      `SELECT g.* FROM groups g JOIN group_roles r ON r.group_id = g.id
       WHERE r.user_id = ? ORDER BY g.created_at DESC`,
    )
    .all(userId) as GroupRow[];
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------
export interface GroupMemberView {
  user_id: string;
  display_name: string;
  username: string;
  public_id: string;
  role: GroupRole;
  granted_by: string | null;
  granted_at: string;
  joined_at: string;
}

export function listGroupMembers(groupId: string): GroupMemberView[] {
  requireGroup(groupId);
  return getDb()
    .prepare(
      `SELECT r.user_id, p.display_name, u.username, u.public_id, r.role,
              r.granted_by, r.granted_at, cm.joined_at
       FROM group_roles r
       JOIN users u ON u.id = r.user_id
       JOIN user_profiles p ON p.user_id = r.user_id
       JOIN conversation_members cm ON cm.conversation_id = (SELECT conversation_id FROM groups WHERE id = ?)
         AND cm.user_id = r.user_id
       WHERE r.group_id = ?
       ORDER BY CASE r.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, p.display_name ASC`,
    )
    .all(groupId, groupId) as GroupMemberView[];
}

export function addMember(
  groupId: string,
  actorId: string,
  userId: string,
): { added: boolean; deduped: boolean; member_count: number } {
  const g = requireGroup(groupId);
  requireAdmin(groupId, actorId);
  const d = getDb();
  if (isGroupMember(groupId, userId)) return { added: false, deduped: true, member_count: memberCount(groupId) };
  if (!d.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(userId))
    fail('成员不存在或未激活', 404, 'MEMBER_NOT_FOUND');
  // 200-person cap, via the shared rule (rules.ts canAddGroupMember).
  const check = canAddGroupMember(memberCount(groupId), 1);
  if (!check.ok) fail(check.reason, 409, check.code);
  const now = nowIso();
  insertMemberRow(d, groupId, g.conversation_id, userId, 'member', actorId, now);
  audit('group_member_add', actorId, { group_id: groupId, user_id: userId }, 'group', groupId);
  return { added: true, deduped: false, member_count: memberCount(groupId) };
}

export function removeMember(
  groupId: string,
  actorId: string,
  userId: string,
): { removed: boolean; member_count: number } {
  const g = requireGroup(groupId);
  const actorRole = requireMember(groupId, actorId);
  if (!isGroupMember(groupId, userId)) fail('该用户不是群成员', 404, 'NOT_MEMBER');
  if (userId === actorId) {
    // Leaving: any member may leave; the owner may not abandon the group.
    if (actorRole === 'owner') fail('群主不可直接退群，请先转让群主或解散群组', 403, 'OWNER_CANNOT_LEAVE');
  } else {
    // Removing someone else requires admin; admins cannot remove the owner
    // or another admin (only the owner may touch admins).
    if (actorRole !== 'owner' && actorRole !== 'admin') fail('仅群管理员可移除成员', 403, 'NOT_GROUP_ADMIN');
    const targetRole = getMemberRole(groupId, userId)!;
    if (targetRole === 'owner') fail('不可移除群主', 403, 'CANNOT_REMOVE_OWNER');
    if (targetRole === 'admin' && actorRole !== 'owner') fail('仅群主可移除管理员', 403, 'NOT_GROUP_OWNER');
  }
  const d = getDb();
  const now = nowIso();
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM group_roles WHERE group_id = ? AND user_id = ?').run(groupId, userId);
    d.prepare(
      `UPDATE conversation_members SET left_at = ?, updated_at = ? WHERE conversation_id = ? AND user_id = ?`,
    ).run(now, now, g.conversation_id, userId);
  });
  tx();
  audit('group_member_remove', actorId, { group_id: groupId, user_id: userId }, 'group', groupId);
  return { removed: true, member_count: memberCount(groupId) };
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------
export function setRole(
  groupId: string,
  actorId: string,
  userId: string,
  role: string,
): { user_id: string; role: GroupRole } {
  requireGroup(groupId);
  requireOwner(groupId, actorId);
  if (role !== 'admin' && role !== 'member')
    fail('角色只能是 admin 或 member（群主不可转让/降级）', 400, 'INVALID_ROLE');
  if (!isGroupMember(groupId, userId)) fail('该用户不是群成员', 404, 'NOT_MEMBER');
  if (userId === actorId) fail('群主不可更改自己的角色', 403, 'CANNOT_CHANGE_SELF');
  if (getMemberRole(groupId, userId) === 'owner') fail('群主角色不可更改', 403, 'CANNOT_CHANGE_OWNER');
  const d = getDb();
  const now = nowIso();
  const tx = d.transaction(() => {
    d.prepare('UPDATE group_roles SET role = ?, granted_by = ?, granted_at = ? WHERE group_id = ? AND user_id = ?').run(
      role, actorId, now, groupId, userId,
    );
    d.prepare('UPDATE conversation_members SET role = ?, updated_at = ? WHERE conversation_id = (SELECT conversation_id FROM groups WHERE id = ?) AND user_id = ?').run(
      role, now, groupId, userId,
    );
  });
  tx();
  audit('group_role_set', actorId, { group_id: groupId, user_id: userId, role }, 'group', groupId);
  return { user_id: userId, role: role as GroupRole };
}

// ---------------------------------------------------------------------------
// Invite links (local token; no external short link)
// ---------------------------------------------------------------------------
export function generateInviteCode(): string {
  return `g-${crypto.randomBytes(12).toString('base64url')}`;
}

export function rotateInviteCode(
  groupId: string,
  actorId: string,
): { invite_code: string; invite_link: string } {
  const g = requireGroup(groupId);
  requireAdmin(groupId, actorId);
  const code = generateInviteCode();
  const now = nowIso();
  getDb()
    .prepare('UPDATE groups SET invite_code = ?, invite_code_created_at = ?, updated_at = ? WHERE id = ?')
    .run(code, now, now, groupId);
  audit('group_invite_rotate', actorId, { group_id: groupId }, 'group', groupId);
  return { invite_code: code, invite_link: `/api/groups/${g.id}/join?code=${code}` };
}

export function getInviteCode(groupId: string, viewerId: string): { invite_code: string | null; invite_link: string | null } {
  const g = requireGroup(groupId);
  requireMember(groupId, viewerId);
  return {
    invite_code: g.invite_code,
    invite_link: g.invite_code ? `/api/groups/${g.id}/join?code=${g.invite_code}` : null,
  };
}

export function joinByInviteCode(
  code: string,
  userId: string,
): { joined: boolean; deduped: boolean; pending_approval: boolean; group_id: string; member_count: number } {
  ensureGroupsSchema();
  const g = getGroupByInviteCode(String(code ?? '').trim());
  if (!g) fail('邀请码无效', 404, 'INVALID_INVITE');
  if (isGroupMember(g.id, userId))
    return { joined: false, deduped: true, pending_approval: false, group_id: g.id, member_count: memberCount(g.id) };
  // Approval: with join_approval on, the user is NOT added; the request
  // is stored as a pending group_join_requests row (deduplicated) and the
  // caller gets 202 pending_approval. An admin approves/rejects it via
  // decideJoinRequest().
  if (g.join_approval) {
    const d = getDb();
    const existing = d
      .prepare("SELECT id FROM group_join_requests WHERE group_id = ? AND user_id = ? AND status = 'pending'")
      .get(g.id, userId) as { id: string } | undefined;
    if (!existing) {
      d.prepare(
        `INSERT INTO group_join_requests (id, group_id, user_id, status, created_at) VALUES (?, ?, ?, 'pending', ?)`,
      ).run(uuidv7(), g.id, userId, nowIso());
    }
    audit('group_join_request', userId, { group_id: g.id }, 'group', g.id);
    return { joined: false, deduped: false, pending_approval: true, group_id: g.id, member_count: memberCount(g.id) };
  }
  const check = canAddGroupMember(memberCount(g.id), 1);
  if (!check.ok) fail(check.reason, 409, check.code);
  const d = getDb();
  if (!d.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(userId))
    fail('用户不存在或未激活', 404, 'NOT_FOUND');
  const now = nowIso();
  // granted_by is the joiner themself (self-join via invite, no inviter recorded).
  insertMemberRow(d, g.id, g.conversation_id, userId, 'member', userId, now);
  // A stale pending request (filed while approval was on, then approval
  // was switched off) is resolved by the successful join.
  d.prepare(
    "UPDATE group_join_requests SET status = 'approved', decided_by = ?, decided_at = ? WHERE group_id = ? AND user_id = ? AND status = 'pending'",
  ).run(userId, now, g.id, userId);
  audit('group_join_invite', userId, { group_id: g.id }, 'group', g.id);
  return { joined: true, deduped: false, pending_approval: false, group_id: g.id, member_count: memberCount(g.id) };
}

// ---------------------------------------------------------------------------
// Group receipts (simplified semantics)
// ---------------------------------------------------------------------------
/** Simplified group receipt semantics (Phase 2): sendMessage() creates one
 *  message_receipts row per OTHER member (initial status 'delivered';
 *  each member's read flips their own row to 'read'). "Delivered" here
 *  therefore means "receipt row exists and is delivered-or-read", i.e.
 *  the count of members the server has recorded the message for — it is
 *  NOT a per-device push acknowledgement, and there is no "seen by"
 *  member list in Phase 2. */
export function groupReceiptSummary(
  messageId: string,
): { message_id: string; total_members: number; delivered: number; read: number } {
  ensureGroupsSchema();
  const d = getDb();
  const m = d.prepare('SELECT conversation_id FROM messages WHERE id = ?').get(messageId) as
    | { conversation_id: string }
    | undefined;
  if (!m) fail('消息不存在', 404, 'NOT_FOUND');
  const total = (
    d.prepare('SELECT count(*) AS n FROM conversation_members WHERE conversation_id = ? AND left_at IS NULL').get(
      m.conversation_id,
    ) as { n: number }
  ).n;
  const rows = d
    .prepare(`SELECT status, count(*) AS n FROM message_receipts WHERE message_id = ? GROUP BY status`)
    .all(messageId) as { status: string; n: number }[];
  const byStatus = new Map(rows.map((r) => [r.status, r.n]));
  const read = byStatus.get('read') ?? 0;
  const delivered = (byStatus.get('delivered') ?? 0) + read;
  return { message_id: messageId, total_members: total, delivered, read };
}

// ---------------------------------------------------------------------------
// Admin moderation (2026-11-13 fix): delete any message, mute members.
// All permission checks are server-side (requireAdmin); the routes only
// translate ApiError into HTTP statuses. Mute enforcement lives in
// assertNotGroupMuted(), called by the send paths (messages POST +
// stickers send) so a muted member cannot bypass it from any client.
// ---------------------------------------------------------------------------

export interface GroupMuteView {
  user_id: string;
  display_name: string;
  username: string;
  muted_by: string | null;
  muted_at: string;
  muted_until: string | null;
}

/** Is the member currently muted? Expired rows count as unmuted. */
export function isGroupMuted(
  groupId: string,
  userId: string,
): { muted: boolean; muted_until: string | null } {
  ensureGroupsSchema();
  const r = getDb()
    .prepare('SELECT muted_until FROM group_mutes WHERE group_id = ? AND user_id = ?')
    .get(groupId, userId) as { muted_until: string | null } | undefined;
  if (!r) return { muted: false, muted_until: null };
  if (r.muted_until && new Date(r.muted_until).getTime() <= Date.now())
    return { muted: false, muted_until: r.muted_until };
  return { muted: true, muted_until: r.muted_until };
}

/** Throw 403 GROUP_MUTED when the sender is muted in this group.
 *  Non-group conversations and non-members pass through (membership is
 *  checked separately by the send route). */
export function assertNotGroupMuted(conversationId: string, userId: string): void {
  const g = getGroupByConversation(conversationId);
  if (!g) return;
  const m = isGroupMuted(g.id, userId);
  if (m.muted) fail('你已被群管理员禁言，暂时无法发言', 403, 'GROUP_MUTED');
}

export function listMutes(groupId: string, viewerId: string): GroupMuteView[] {
  requireGroup(groupId);
  requireAdmin(groupId, viewerId);
  ensureGroupsSchema();
  const now = nowIso();
  return getDb()
    .prepare(
      `SELECT m.user_id, p.display_name, u.username, m.muted_by, m.muted_at, m.muted_until
       FROM group_mutes m
       JOIN users u ON u.id = m.user_id
       JOIN user_profiles p ON p.user_id = m.user_id
       WHERE m.group_id = ? AND (m.muted_until IS NULL OR m.muted_until > ?)
       ORDER BY m.muted_at DESC`,
    )
    .all(groupId, now) as GroupMuteView[];
}

export function muteMember(
  groupId: string,
  actorId: string,
  userId: string,
  durationSeconds?: number | null,
): { user_id: string; muted: boolean; muted_until: string | null } {
  const g = requireGroup(groupId);
  const actorRole = requireAdmin(groupId, actorId);
  if (!isGroupMember(groupId, userId)) fail('该用户不是群成员', 404, 'NOT_MEMBER');
  if (userId === actorId) fail('不可禁言自己', 403, 'CANNOT_MUTE_SELF');
  const targetRole = getMemberRole(groupId, userId)!;
  if (targetRole === 'owner') fail('不可禁言群主', 403, 'CANNOT_MUTE_OWNER');
  if (targetRole === 'admin' && actorRole !== 'owner') fail('仅群主可禁言管理员', 403, 'NOT_GROUP_OWNER');
  if (durationSeconds !== undefined && durationSeconds !== null) {
    if (!Number.isInteger(durationSeconds) || durationSeconds <= 0)
      fail('禁言时长须为大于 0 的整数秒数', 400, 'INVALID_DURATION');
  }
  const now = nowIso();
  const until =
    durationSeconds === undefined || durationSeconds === null
      ? null
      : new Date(Date.now() + durationSeconds * 1000).toISOString();
  getDb()
    .prepare(
      `INSERT INTO group_mutes (id, group_id, user_id, muted_by, muted_at, muted_until)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(group_id, user_id) DO UPDATE SET muted_by = excluded.muted_by, muted_at = excluded.muted_at, muted_until = excluded.muted_until`,
    )
    .run(uuidv7(), groupId, userId, actorId, now, until);
  audit('group_member_mute', actorId, { group_id: g.id, user_id: userId, muted_until: until }, 'group', groupId);
  return { user_id: userId, muted: true, muted_until: until };
}

export function unmuteMember(
  groupId: string,
  actorId: string,
  userId: string,
): { user_id: string; muted: boolean } {
  requireGroup(groupId);
  requireAdmin(groupId, actorId);
  ensureGroupsSchema();
  getDb().prepare('DELETE FROM group_mutes WHERE group_id = ? AND user_id = ?').run(groupId, userId);
  audit('group_member_unmute', actorId, { group_id: groupId, user_id: userId }, 'group', groupId);
  return { user_id: userId, muted: false };
}

/** Admin hard-delete of any message in the group. The row is removed
 *  (not a recall placeholder) together with its receipts; attachments
 *  keep their file rows with message_id set NULL by FK. If the deleted
 *  message was the conversation snapshot, the snapshot is rebuilt from
 *  the latest remaining message (or cleared). */
export function deleteGroupMessage(
  groupId: string,
  actorId: string,
  messageId: string,
): { deleted: boolean; message_id: string } {
  const g = requireGroup(groupId);
  requireAdmin(groupId, actorId);
  const d = getDb();
  const m = d.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as
    | { id: string; conversation_id: string }
    | undefined;
  if (!m || m.conversation_id !== g.conversation_id) fail('消息不存在于该群组', 404, 'NOT_FOUND');
  const conv = d.prepare('SELECT last_message_id FROM conversations WHERE id = ?').get(g.conversation_id) as
    | { last_message_id: string | null }
    | undefined;
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM message_receipts WHERE message_id = ?').run(messageId);
    d.prepare('DELETE FROM messages WHERE id = ?').run(messageId);
    if (conv?.last_message_id === messageId) {
      const latest = d.prepare(
        `SELECT id, type, body, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
      ).get(g.conversation_id) as
        | { id: string; type: string; body: string | null; created_at: string }
        | undefined;
      if (latest) {
        // previewFor lives in chat.ts; inline the same mapping to avoid a
        // groups -> chat import cycle (chat.ts does not import groups).
        const preview =
          latest.type === 'image' ? '[图片]'
          : latest.type === 'video' ? '[视频]'
          : latest.type === 'audio' ? '[语音消息]'
          : latest.type === 'file' ? '[文件]'
          : (latest.body || '').slice(0, 60);
        d.prepare(
          `UPDATE conversations SET last_message_id = ?, last_message_at = ?, last_message_preview = ?, updated_at = ? WHERE id = ?`,
        ).run(latest.id, latest.created_at, preview, nowIso(), g.conversation_id);
      } else {
        d.prepare(
          `UPDATE conversations SET last_message_id = NULL, last_message_at = NULL, last_message_preview = NULL, updated_at = ? WHERE id = ?`,
        ).run(nowIso(), g.conversation_id);
      }
    }
  });
  tx();
  audit('group_message_delete', actorId, { group_id: groupId, message_id: messageId }, 'group', groupId);
  return { deleted: true, message_id: messageId };
}

// ---------------------------------------------------------------------------
// Join approval queue (2026-11-13 fix)
// ---------------------------------------------------------------------------

export interface GroupJoinRequestView {
  id: string;
  user_id: string;
  display_name: string;
  username: string;
  status: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
}

export function listJoinRequests(groupId: string, viewerId: string): GroupJoinRequestView[] {
  requireGroup(groupId);
  requireAdmin(groupId, viewerId);
  ensureGroupsSchema();
  return getDb()
    .prepare(
      `SELECT r.id, r.user_id, p.display_name, u.username, r.status, r.created_at, r.decided_by, r.decided_at
       FROM group_join_requests r
       JOIN users u ON u.id = r.user_id
       JOIN user_profiles p ON p.user_id = r.user_id
       WHERE r.group_id = ?
       ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC
       LIMIT 50`,
    )
    .all(groupId) as GroupJoinRequestView[];
}

export function decideJoinRequest(
  groupId: string,
  actorId: string,
  requestId: string,
  action: 'approve' | 'reject',
): { request_id: string; status: string; member_count: number } {
  const g = requireGroup(groupId);
  requireAdmin(groupId, actorId);
  ensureGroupsSchema();
  const d = getDb();
  const r = d.prepare('SELECT * FROM group_join_requests WHERE id = ? AND group_id = ?').get(requestId, groupId) as
    | { id: string; user_id: string; status: string }
    | undefined;
  if (!r) fail('入群申请不存在', 404, 'NOT_FOUND');
  if (r.status !== 'pending') fail('该申请已处理', 409, 'ALREADY_DECIDED');
  const now = nowIso();
  if (action === 'reject') {
    d.prepare("UPDATE group_join_requests SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?").run(
      actorId, now, requestId,
    );
    audit('group_join_reject', actorId, { group_id: groupId, user_id: r.user_id }, 'group', groupId);
    return { request_id: requestId, status: 'rejected', member_count: memberCount(groupId) };
  }
  // Approve: capacity check first, then add the member.
  const check = canAddGroupMember(memberCount(groupId), 1);
  if (!check.ok) fail(check.reason, 409, check.code);
  if (!d.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(r.user_id))
    fail('申请人不存在或未激活', 404, 'MEMBER_NOT_FOUND');
  const tx = d.transaction(() => {
    if (!isGroupMember(groupId, r.user_id)) insertMemberRow(d, groupId, g.conversation_id, r.user_id, 'member', actorId, now);
    d.prepare("UPDATE group_join_requests SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?").run(
      actorId, now, requestId,
    );
  });
  tx();
  audit('group_join_approve', actorId, { group_id: groupId, user_id: r.user_id }, 'group', groupId);
  return { request_id: requestId, status: 'approved', member_count: memberCount(groupId) };
}
