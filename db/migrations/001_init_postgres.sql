-- MESSENGER NEXT Phase 1A — PostgreSQL migration (future deploy target)
-- ============================================================
-- Target region (DESIGN ANNOTATION ONLY): Singapore (SG).
-- This file was NOT executed against any real database in Phase 1A:
-- no Supabase/Cloudflare resource was created. It is the forward
-- migration for the Phase 0 design (DATABASE_SCHEMA.md, 20 tables
-- trimmed to the 14 tables Phase 1A needs + 2 aux token tables).
-- PostgreSQL 17/18. UUIDv7 via pgcrypto/app-layer (PG18: uuidv7()).
-- ============================================================
-- SET TIME ZONE 'UTC';

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE user_status AS ENUM ('pending_verification','active','suspended','deactivated','banned');
CREATE TYPE conversation_type AS ENUM ('direct','group','channel','system');
CREATE TYPE message_type AS ENUM ('text','image','video','file','audio','sticker','location','system');
CREATE TYPE message_status AS ENUM ('sending','sent','delivered','read','failed');
CREATE TYPE friend_request_status AS ENUM ('pending','accepted','rejected','cancelled','expired');
CREATE TYPE report_status AS ENUM ('pending','reviewing','resolved','rejected');
CREATE TYPE report_target_type AS ENUM ('user','message','group','channel');
CREATE TYPE audit_event_type AS ENUM ('login','login_failed','logout','password_change','password_reset','email_verify','profile_update','session_revoke','block','unblock','report_create','admin_action','data_export','data_delete');

CREATE TABLE users (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  public_id             TEXT NOT NULL UNIQUE CHECK (public_id ~ '^MN[0-9]{8}$'),
  email                 CITEXT NOT NULL UNIQUE,
  username              CITEXT NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_.]{3,32}$'),
  password_hash         TEXT NOT NULL,
  status                user_status NOT NULL DEFAULT 'pending_verification',
  email_verified_at     TIMESTAMPTZ,
  totp_enabled          BOOLEAN NOT NULL DEFAULT FALSE,
  failed_login_count    SMALLINT NOT NULL DEFAULT 0,
  locked_until          TIMESTAMPTZ,
  password_changed_at   TIMESTAMPTZ,
  username_changed_at   TIMESTAMPTZ,
  public_id_changed_at  TIMESTAMPTZ,
  last_login_at         TIMESTAMPTZ,
  last_login_ip         INET,
  deleted_at            TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_profiles (
  user_id               UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name          TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 32),
  bio                   TEXT CHECK (char_length(bio) <= 200),
  avatar_attachment_id  UUID REFERENCES attachments(id) ON DELETE SET NULL,
  gender                TEXT CHECK (gender IN ('male','female','other','prefer_not_to_say')),
  region                TEXT,
  birthday              DATE,
  is_searchable         BOOLEAN NOT NULL DEFAULT TRUE,
  allow_friend_request  BOOLEAN NOT NULL DEFAULT TRUE,
  read_receipts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_sessions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id           UUID REFERENCES devices(id) ON DELETE SET NULL,
  refresh_token_hash  TEXT NOT NULL UNIQUE,
  access_token_hash   TEXT,
  ip_address          INET,
  user_agent          TEXT,
  last_active_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at          TIMESTAMPTZ NOT NULL,
  revoked_at          TIMESTAMPTZ,
  revoked_reason      TEXT CHECK (revoked_reason IN ('logout','password_change','admin','token_reuse','device_removed')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_fingerprint  TEXT NOT NULL,
  device_name         TEXT NOT NULL,
  device_type         TEXT NOT NULL CHECK (device_type IN ('ios','android','web','desktop','unknown')),
  last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_trusted          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, device_fingerprint)
);

CREATE TABLE contacts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remark          TEXT CHECK (char_length(remark) <= 32),
  is_starred      BOOLEAN NOT NULL DEFAULT FALSE,
  is_muted        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, contact_user_id),
  CHECK (user_id <> contact_user_id)
);

CREATE TABLE friend_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status          friend_request_status NOT NULL DEFAULT 'pending',
  message         TEXT CHECK (char_length(message) <= 100),
  source          TEXT CHECK (source IN ('search','qr_code','group','channel','contact_import','unknown')),
  responded_at    TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '30 days'),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (requester_id <> addressee_id)
);
CREATE UNIQUE INDEX friend_requests_pending_unique ON friend_requests(requester_id, addressee_id) WHERE status = 'pending';

CREATE TABLE conversations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type            conversation_type NOT NULL,
  group_id        UUID,
  channel_id      UUID,
  title           TEXT,
  last_message_id UUID,
  last_message_at TIMESTAMPTZ,
  last_message_preview TEXT,
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE conversation_members (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id     UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  nickname_in_conversation TEXT CHECK (char_length(nickname_in_conversation) <= 32),
  is_muted            BOOLEAN NOT NULL DEFAULT FALSE,
  is_pinned           BOOLEAN NOT NULL DEFAULT FALSE,
  last_read_message_id UUID,
  last_read_at        TIMESTAMPTZ,
  joined_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, user_id)
);

CREATE TABLE messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_message_id TEXT NOT NULL,
  type            message_type NOT NULL DEFAULT 'text',
  body            TEXT,
  reply_to_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  forwarded_from_message_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  forwarded_from_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  is_edited       BOOLEAN NOT NULL DEFAULT FALSE,
  edited_at       TIMESTAMPTZ,
  edit_history    JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_recalled     BOOLEAN NOT NULL DEFAULT FALSE,
  recalled_at     TIMESTAMPTZ,
  recalled_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  is_deleted_for_sender BOOLEAN NOT NULL DEFAULT FALSE,
  moderation_hidden BOOLEAN NOT NULL DEFAULT FALSE, -- set only by human review (hide_temporarily); never automatic
  status          message_status NOT NULL DEFAULT 'sent',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, sender_id, client_message_id)
);

CREATE TABLE message_receipts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id      UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status          message_status NOT NULL DEFAULT 'delivered',
  delivered_at    TIMESTAMPTZ,
  read_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, user_id)
);

CREATE TABLE attachments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  uploader_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id      UUID REFERENCES messages(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
  storage_key     TEXT NOT NULL UNIQUE,
  storage_bucket  TEXT NOT NULL DEFAULT 'messenger-next-media',
  file_name       TEXT NOT NULL,
  mime_type       TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
  kind            TEXT NOT NULL CHECK (kind IN ('image','video','file','audio','sticker')),
  width           INTEGER,
  height          INTEGER,
  duration_ms     INTEGER,
  thumbnail_key   TEXT,
  sha256          TEXT NOT NULL,
  scan_status     TEXT NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','failed')),
  is_public       BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE reports (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type     report_target_type NOT NULL,
  target_id       UUID NOT NULL,
  target_snapshot JSONB,
  reason          TEXT NOT NULL CHECK (reason IN ('spam','harassment','violence','pornography','fraud','illegal','other')),
  description     TEXT CHECK (char_length(description) <= 1000),
  status          report_status NOT NULL DEFAULT 'pending',
  reviewed_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at     TIMESTAMPTZ,
  review_note     TEXT,
  action          TEXT CHECK (action IN ('dismiss','hide_temporarily','approve_manual_review','ban_user','remove_content')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE blocks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason          TEXT CHECK (char_length(reason) <= 200),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE TABLE audit_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID REFERENCES users(id) ON DELETE SET NULL,
  event           audit_event_type NOT NULL,
  target_type     TEXT,
  target_id       UUID,
  ip_address      INET,
  user_agent      TEXT,
  details         JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE email_verification_codes (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash       TEXT NOT NULL,
  attempts        SMALLINT NOT NULL DEFAULT 0,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE password_reset_tokens (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash      TEXT NOT NULL UNIQUE,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes (Phase 0 DATABASE_SCHEMA §4, trimmed to Phase 1A tables)
CREATE INDEX users_status_created_idx ON users(status, created_at);
CREATE INDEX user_sessions_user_idx ON user_sessions(user_id, last_active_at DESC);
CREATE INDEX user_sessions_expires_idx ON user_sessions(expires_at);
CREATE INDEX devices_user_idx ON devices(user_id, last_seen_at DESC);
CREATE INDEX contacts_user_idx ON contacts(user_id, created_at DESC);
CREATE INDEX contacts_contact_idx ON contacts(contact_user_id);
CREATE INDEX friend_requests_addressee_idx ON friend_requests(addressee_id, status, created_at DESC);
CREATE INDEX friend_requests_requester_idx ON friend_requests(requester_id, status);
CREATE INDEX conversations_last_msg_idx ON conversations(last_message_at DESC);
CREATE INDEX conv_members_user_idx ON conversation_members(user_id, is_pinned DESC, updated_at DESC);
CREATE INDEX conv_members_conv_idx ON conversation_members(conversation_id, user_id);
CREATE INDEX messages_conv_created_idx ON messages(conversation_id, created_at DESC, id DESC);
CREATE INDEX messages_sender_idx ON messages(sender_id, created_at DESC);
CREATE INDEX messages_reply_idx ON messages(reply_to_message_id);
CREATE INDEX receipts_message_idx ON message_receipts(message_id, user_id);
CREATE INDEX receipts_user_idx ON message_receipts(user_id, created_at DESC);
CREATE INDEX attachments_msg_idx ON attachments(message_id);
CREATE INDEX attachments_uploader_idx ON attachments(uploader_id, created_at DESC);
CREATE INDEX attachments_sha_idx ON attachments(sha256);
CREATE INDEX reports_status_idx ON reports(status, created_at DESC);
CREATE INDEX reports_target_idx ON reports(target_type, target_id, created_at DESC);
CREATE INDEX blocks_blocker_idx ON blocks(blocker_id, blocked_id);
CREATE INDEX blocks_blocked_idx ON blocks(blocked_id);
CREATE INDEX audit_user_idx ON audit_logs(user_id, created_at DESC);
CREATE INDEX audit_event_idx ON audit_logs(event, created_at DESC);
-- NOTE: Phase 0 also lists messages_search_idx (GIN search_vector) and
-- messages_body_trgm_idx / profiles_display_name_trgm_idx (pg_trgm).
-- Phase 1A SQLite uses LIKE substring search; the PG GIN/trgm indexes are
-- deferred to the Phase 2 full-text work (see KNOWN_ISSUES.md).
