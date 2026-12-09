// SQLite (better-sqlite3) data layer — local-only for Phase 1A.
// Phase 0 target was PostgreSQL (Supabase, region SG for future deploy);
// the Postgres-compatible migration lives in db/migrations/001_init_postgres.sql
// and mirrors these tables/columns/indexes. SQLite here uses the same names
// and constraints (types adapted: UUID->TEXT, TIMESTAMPTZ->TEXT ISO, INET->TEXT,
// CITEXT->TEXT COLLATE NOCASE, JSONB->TEXT, enums->TEXT+CHECK).
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { uuidv7, nowIso } from './ids';

export type Db = Database.Database;

let db: Db | null = null;

export function dbPath(): string {
  return (
    process.env.DB_PATH ||
    path.join(process.cwd(), 'data', 'messenger-next.db')
  );
}

export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE CHECK (public_id GLOB 'MN[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(username) BETWEEN 3 AND 32),
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_verification' CHECK (status IN ('pending_verification','active','suspended','deactivated','banned')),
  email_verified_at TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  password_changed_at TEXT,
  username_changed_at TEXT,
  public_id_changed_at TEXT,
  last_login_at TEXT,
  last_login_ip TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 32),
  bio TEXT CHECK (bio IS NULL OR length(bio) <= 200),
  avatar_attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
  gender TEXT CHECK (gender IN ('male','female','other','prefer_not_to_say')),
  region TEXT,
  birthday TEXT,
  is_searchable INTEGER NOT NULL DEFAULT 1,
  allow_friend_request INTEGER NOT NULL DEFAULT 1,
  read_receipts_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  access_token_hash TEXT,
  ip_address TEXT,
  user_agent TEXT,
  last_active_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  access_expires_at TEXT,
  revoked_at TEXT,
  revoked_reason TEXT CHECK (revoked_reason IN ('logout','password_change','admin','token_reuse','device_removed')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_fingerprint TEXT NOT NULL,
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL CHECK (device_type IN ('ios','android','web','desktop','unknown')),
  last_seen_at TEXT NOT NULL,
  is_trusted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, device_fingerprint)
);
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remark TEXT CHECK (remark IS NULL OR length(remark) <= 32),
  is_starred INTEGER NOT NULL DEFAULT 0,
  is_muted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, contact_user_id),
  CHECK (user_id <> contact_user_id)
);
CREATE TABLE IF NOT EXISTS friend_requests (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','cancelled','expired')),
  message TEXT CHECK (message IS NULL OR length(message) <= 100),
  source TEXT CHECK (source IN ('search','qr_code','group','channel','contact_import','unknown')),
  responded_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (requester_id <> addressee_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS friend_requests_pending_unique ON friend_requests(requester_id, addressee_id) WHERE status = 'pending';
-- Phase 1B: conversations.kind mirrors type for channel/saved kinds.
-- type CHECK gained 'saved' (Saved Messages reuse conversations).
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('direct','group','channel','saved','system')),
  kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct','group','channel','saved')),
  group_id TEXT,
  channel_id TEXT,
  title TEXT,
  last_message_id TEXT,
  last_message_at TEXT,
  last_message_preview TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  nickname_in_conversation TEXT CHECK (nickname_in_conversation IS NULL OR length(nickname_in_conversation) <= 32),
  is_muted INTEGER NOT NULL DEFAULT 0,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  pinned_at TEXT,
  is_archived INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  folder_id TEXT,
  last_read_message_id TEXT,
  last_read_at TEXT,
  joined_at TEXT NOT NULL,
  left_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_message_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'text' CHECK (type IN ('text','image','video','file','audio','sticker','location','system')),
  body TEXT,
  reply_to_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  forwarded_from_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  forwarded_from_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  is_edited INTEGER NOT NULL DEFAULT 0,
  edited_at TEXT,
  edit_history TEXT NOT NULL DEFAULT '[]',
  is_recalled INTEGER NOT NULL DEFAULT 0,
  recalled_at TEXT,
  recalled_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  is_deleted_for_sender INTEGER NOT NULL DEFAULT 0,
  moderation_hidden INTEGER NOT NULL DEFAULT 0, -- set only by human review (hide_temporarily); never automatic
  view_count INTEGER NOT NULL DEFAULT 0, -- Phase 1B: only channel posts count views
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sending','sent','delivered','read','failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (conversation_id, sender_id, client_message_id)
);
CREATE TABLE IF NOT EXISTS message_receipts (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'delivered' CHECK (status IN ('sent','delivered','read')),
  delivered_at TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  storage_bucket TEXT NOT NULL DEFAULT 'messenger-next-media',
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
  kind TEXT NOT NULL CHECK (kind IN ('image','video','file','audio','sticker')),
  width INTEGER,
  height INTEGER,
  duration_ms INTEGER,
  thumbnail_key TEXT,
  sha256 TEXT NOT NULL,
  scan_status TEXT NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','failed')),
  is_public INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('user','message','group','channel','bot','sticker_pack')),
  target_id TEXT NOT NULL,
  target_snapshot TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('spam','harassment','violence','pornography','fraud','illegal','other')),
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewing','resolved','rejected')),
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_note TEXT,
  action TEXT CHECK (action IN ('dismiss','hide_temporarily','approve_manual_review','ban_user','remove_content')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS blocks (
  id TEXT PRIMARY KEY,
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 200),
  created_at TEXT NOT NULL,
  UNIQUE (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  ip_address TEXT,
  user_agent TEXT,
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS email_verification_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS users_email_unique ON users(email);
CREATE INDEX IF NOT EXISTS users_username_unique ON users(username);
CREATE INDEX IF NOT EXISTS users_public_id_unique ON users(public_id);
CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions(user_id, last_active_at DESC);
CREATE INDEX IF NOT EXISTS devices_user_idx ON devices(user_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS contacts_user_idx ON contacts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS friend_requests_addressee_idx ON friend_requests(addressee_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS friend_requests_requester_idx ON friend_requests(requester_id, status);
CREATE INDEX IF NOT EXISTS conv_members_user_idx ON conversation_members(user_id, is_pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS conv_members_conv_idx ON conversation_members(conversation_id, user_id);
CREATE INDEX IF NOT EXISTS messages_conv_created_idx ON messages(conversation_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_sender_idx ON messages(sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS receipts_message_idx ON message_receipts(message_id, user_id);
CREATE INDEX IF NOT EXISTS attachments_msg_idx ON attachments(message_id);
CREATE INDEX IF NOT EXISTS attachments_sha_idx ON attachments(sha256);
CREATE INDEX IF NOT EXISTS reports_status_idx ON reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS reports_target_idx ON reports(target_type, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS blocks_blocker_idx ON blocks(blocker_id, blocked_id);
CREATE INDEX IF NOT EXISTS audit_user_idx ON audit_logs(user_id, created_at DESC);
-- ================= Phase 1B (channels / folders / usernames) =================
-- A channel is a conversation (kind='channel') plus this metadata row.
-- Subscribers are NOT conversation_members (members could post via the
-- generic messages route); read access is checked against subscriptions.
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 64),
  description TEXT CHECK (description IS NULL OR length(description) <= 500),
  username TEXT UNIQUE COLLATE NOCASE CHECK (username IS NULL OR length(username) BETWEEN 3 AND 32),
  is_public INTEGER NOT NULL DEFAULT 1,
  subscriber_count INTEGER NOT NULL DEFAULT 0 CHECK (subscriber_count >= 0),
  discussion_group_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_subscriptions (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted INTEGER NOT NULL DEFAULT 0,
  subscribed_at TEXT NOT NULL,
  UNIQUE (channel_id, user_id)
);
CREATE TABLE IF NOT EXISTS chat_folders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 32),
  icon TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folder_members (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES chat_folders(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (folder_id, conversation_id)
);
-- Channel post view dedup: one counted view per (message, user) per 24h.
CREATE TABLE IF NOT EXISTS channel_post_views (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at TEXT NOT NULL,
  UNIQUE (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS channels_owner_idx ON channels(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS channels_username_idx ON channels(username);
CREATE INDEX IF NOT EXISTS channel_subs_channel_idx ON channel_subscriptions(channel_id, subscribed_at DESC);
CREATE INDEX IF NOT EXISTS channel_subs_user_idx ON channel_subscriptions(user_id, subscribed_at DESC);
CREATE INDEX IF NOT EXISTS folders_owner_idx ON chat_folders(owner_id, sort_order);
CREATE INDEX IF NOT EXISTS folder_members_folder_idx ON folder_members(folder_id, conversation_id);
CREATE INDEX IF NOT EXISTS channel_post_views_msg_idx ON channel_post_views(message_id, user_id);
-- L1: a recalled message must not keep its "edited" mark. The recall route
-- (outside Phase 1B ownership) only sets is_recalled/body, so the DB
-- enforces the clearing for every recall path, including old rows via
-- the Phase 1B migration backfill.
CREATE TRIGGER IF NOT EXISTS trg_messages_recall_clear_edited
AFTER UPDATE OF is_recalled ON messages WHEN NEW.is_recalled = 1
BEGIN
  UPDATE messages SET is_edited = 0, edited_at = NULL WHERE id = NEW.id;
END;
-- D8/L5: a report snapshot of a recalled message must not leak the
-- internal '{"recalled":true}' placeholder body to reviewers. The
-- snapshot is JSON text; the placeholder appears JSON-escaped inside it
-- as {"recalled":true} with only the quotes escaped, so the pattern is
-- built with char() to match exactly. Normal snapshots are untouched.
CREATE TRIGGER IF NOT EXISTS trg_reports_snapshot_sanitize_recalled
AFTER INSERT ON reports WHEN NEW.target_snapshot LIKE '%recalled%'
BEGIN
  UPDATE reports SET target_snapshot = replace(
    NEW.target_snapshot,
    '{' || char(92) || char(34) || 'recalled' || char(92) || char(34) || ':true}',
    '已撤回'
  ) WHERE id = NEW.id;
END;
-- ================= Phase 2 (groups / bots / stickers / calls) =================
-- Canonical DDL mirrors db/migrations/003_groups_sqlite.sql,
-- 004_bots_stickers_sqlite.sql and 005_calls_sqlite.sql (same tables,
-- columns and indexes). CREATE TABLE IF NOT EXISTS applies to fresh and
-- pre-existing databases alike; the two new messages columns are added
-- by applyPhase2Migration() below (ALTER TABLE is run-once, guarded).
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
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(username) BETWEEN 3 AND 32 AND username LIKE '%bot'),
  token_hash TEXT NOT NULL,
  description TEXT CHECK (description IS NULL OR length(description) <= 500),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_commands (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  command TEXT NOT NULL CHECK (command GLOB '/[a-z0-9_]*'),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL,
  UNIQUE (bot_id, command)
);
CREATE TABLE IF NOT EXISTS sticker_packs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 64),
  short_name TEXT NOT NULL UNIQUE COLLATE NOCASE
    CHECK (length(short_name) BETWEEN 3 AND 32),
  is_official INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stickers (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  file_key TEXT NOT NULL,
  emoji TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_sticker_packs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_id TEXT NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
  installed_at TEXT NOT NULL,
  UNIQUE (user_id, pack_id)
);
CREATE INDEX IF NOT EXISTS bots_owner_idx ON bots(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bots_user_idx ON bots(user_id);
CREATE INDEX IF NOT EXISTS bot_commands_bot_idx ON bot_commands(bot_id, command);
CREATE INDEX IF NOT EXISTS sticker_packs_owner_idx ON sticker_packs(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sticker_packs_short_name_idx ON sticker_packs(short_name);
CREATE INDEX IF NOT EXISTS stickers_pack_idx ON stickers(pack_id, sort_order);
CREATE INDEX IF NOT EXISTS user_sticker_packs_user_idx ON user_sticker_packs(user_id, installed_at DESC);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  callee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('audio', 'video')),
  status TEXT NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'ongoing', 'ended', 'missed', 'declined')),
  started_at TEXT,
  ended_at TEXT,
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (caller_id <> callee_id)
);
CREATE INDEX IF NOT EXISTS calls_conv_idx ON calls(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_caller_idx ON calls(caller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_callee_idx ON calls(callee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS calls_live_idx ON calls(callee_id, status) WHERE status IN ('ringing', 'ongoing');
CREATE INDEX IF NOT EXISTS calls_updated_idx ON calls(updated_at);
`;

export function getDb(): Db {
  if (db) return db;
  const p = dbPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  db = new Database(p);
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  applyPhase1BMigration(db);
  applyPhase2Migration(db);
  applyAccessExpiryMigration(db);
  return db;
}

// ---------- Route A simplified: access-token expiry (S2) ----------
// access_expires_at is the 15-minute access-token deadline; expires_at
// remains the 30-day refresh-token deadline. Idempotent: the column is
// added once, and existing rows are backfilled to created_at + 15 min
// (so pre-fix sessions' access tokens are already expired; refresh still
// works via expires_at).
export function applyAccessExpiryMigration(d: Db): void {
  if (!addColumnIfMissing(d, 'user_sessions', 'access_expires_at TEXT', 'access_expires_at')) return;
  d.exec(
    `UPDATE user_sessions SET access_expires_at = datetime(created_at, '+15 minutes') WHERE access_expires_at IS NULL`,
  );
}

// ---------- Phase 2 migration for pre-existing databases ----------
// New tables are covered by SCHEMA_SQL above (CREATE TABLE IF NOT EXISTS
// runs on every getDb()). Only the two new messages columns need ALTER
// TABLE, guarded so re-running is a no-op. Mirrors
// db/migrations/004_bots_stickers_sqlite.sql §2.
export function applyPhase2Migration(d: Db): void {
  addColumnIfMissing(d, 'messages', 'via_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL', 'via_bot_id');
  addColumnIfMissing(d, 'messages', 'sticker_id TEXT REFERENCES stickers(id) ON DELETE SET NULL', 'sticker_id');
}

// ---------- Phase 1B migration for pre-existing databases ----------
// SCHEMA_SQL above only creates missing tables/columns for a FRESH db
// (CREATE TABLE IF NOT EXISTS never alters an existing table). This runner
// upgrades a Phase 1A database in place, idempotently: every step checks
// PRAGMA table_info / sqlite_master first, so re-running it is a no-op.
// It is the idempotent application path; db/migrations/002_phase1b_*.sql
// is the canonical human-readable DDL (same steps; the SQLite file notes
// which statements are run-once in raw SQL).
function tableSql(d: Db, name: string): string {
  const row = d.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) as
    | { sql: string }
    | undefined;
  return row?.sql ?? '';
}

function hasColumn(d: Db, table: string, col: string): boolean {
  const cols = d.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === col);
}

function addColumnIfMissing(d: Db, table: string, ddl: string, col: string): boolean {
  if (hasColumn(d, table, col)) return false;
  d.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  return true;
}

/** Rebuild a table to change a CHECK constraint (SQLite cannot ALTER CHECK).
 *  newTableDdl is the full CREATE TABLE for `<table>__phase1b_new`. */
function rebuildTable(d: Db, table: string, newTableDdl: string, columns: string, selectList: string): void {
  d.exec('PRAGMA foreign_keys = OFF');
  try {
    const tx = d.transaction(() => {
      d.exec(newTableDdl);
      d.exec(`INSERT INTO ${table}__phase1b_new (${columns}) SELECT ${selectList} FROM ${table}`);
      d.exec(`DROP TABLE ${table}`);
      d.exec(`ALTER TABLE ${table}__phase1b_new RENAME TO ${table}`);
    });
    tx();
  } finally {
    d.exec('PRAGMA foreign_keys = ON');
  }
}

const CONVERSATIONS_PHASE1B_DDL = `CREATE TABLE conversations__phase1b_new (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('direct','group','channel','saved','system')),
  kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct','group','channel','saved')),
  group_id TEXT,
  channel_id TEXT,
  title TEXT,
  last_message_id TEXT,
  last_message_at TEXT,
  last_message_preview TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

const REPORTS_PHASE1B_DDL = `CREATE TABLE reports__phase1b_new (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('user','message','group','channel','bot','sticker_pack')),
  target_id TEXT NOT NULL,
  target_snapshot TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('spam','harassment','violence','pornography','fraud','illegal','other')),
  description TEXT CHECK (description IS NULL OR length(description) <= 1000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewing','resolved','rejected')),
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_note TEXT,
  action TEXT CHECK (action IN ('dismiss','hide_temporarily','approve_manual_review','ban_user','remove_content')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

export function applyPhase1BMigration(d: Db): void {
  let changed = false;
  // conversations: 'saved' type (CHECK change => rebuild) + kind column.
  if (!tableSql(d, 'conversations').includes("'saved'")) {
    rebuildTable(
      d,
      'conversations',
      CONVERSATIONS_PHASE1B_DDL,
      'id, type, kind, group_id, channel_id, title, last_message_id, last_message_at, last_message_preview, created_by, created_at, updated_at',
      `id, type, CASE WHEN type IN ('direct','group','channel') THEN type ELSE 'direct' END, group_id, channel_id, title, last_message_id, last_message_at, last_message_preview, created_by, created_at, updated_at`,
    );
    changed = true;
  } else if (addColumnIfMissing(d, 'conversations', `kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct','group','channel','saved'))`, 'kind')) {
    d.exec(
      `UPDATE conversations SET kind = CASE WHEN type IN ('direct','group','channel') THEN type ELSE 'direct' END`,
    );
    changed = true;
  }
  // conversation_members: pin/mute/archive/folder state.
  changed = addColumnIfMissing(d, 'conversation_members', 'pinned_at TEXT', 'pinned_at') || changed;
  changed = addColumnIfMissing(d, 'conversation_members', 'is_archived INTEGER NOT NULL DEFAULT 0', 'is_archived') || changed;
  changed = addColumnIfMissing(d, 'conversation_members', 'archived_at TEXT', 'archived_at') || changed;
  changed = addColumnIfMissing(d, 'conversation_members', 'folder_id TEXT', 'folder_id') || changed;
  // messages: channel post view counter.
  changed = addColumnIfMissing(d, 'messages', 'view_count INTEGER NOT NULL DEFAULT 0', 'view_count') || changed;
  // reports: bot / sticker_pack target types (CHECK change => rebuild).
  if (!tableSql(d, 'reports').includes("'sticker_pack'")) {
    rebuildTable(
      d,
      'reports',
      REPORTS_PHASE1B_DDL,
      'id, reporter_id, target_type, target_id, target_snapshot, reason, description, status, reviewed_by, reviewed_at, review_note, action, created_at, updated_at',
      'id, reporter_id, target_type, target_id, target_snapshot, reason, description, status, reviewed_by, reviewed_at, review_note, action, created_at, updated_at',
    );
    // DROP TABLE also drops its indexes; recreate them.
    d.exec(`CREATE INDEX IF NOT EXISTS reports_status_idx ON reports(status, created_at DESC)`);
    d.exec(`CREATE INDEX IF NOT EXISTS reports_target_idx ON reports(target_type, target_id, created_at DESC)`);
    changed = true;
  }
  // Backfills (only when something actually changed; also fixes rows that
  // predate the recall trigger, e.g. Playwright's edited-then-recalled rows).
  if (changed) {
    d.exec(`UPDATE messages SET is_edited = 0, edited_at = NULL WHERE is_recalled = 1 AND is_edited = 1`);
    // users.username / username_changed_at already exist since Phase 1A; nothing to add.
  }
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

export function audit(
  event: string,
  userId: string | null,
  details: Record<string, unknown> = {},
  targetType?: string,
  targetId?: string,
): void {
  // Never log passwords/tokens/plaintext message bodies — details are caller-controlled.
  const d = getDb();
  d.prepare(
    `INSERT INTO audit_logs (id, user_id, event, target_type, target_id, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(uuidv7(), userId, event, targetType ?? null, targetId ?? null, JSON.stringify(details), nowIso());
}
