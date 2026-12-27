-- Telegram Business for the beta. Additive only: no existing table or row is changed.
CREATE TABLE telegram_challenges (token_hash TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, telegram_user_id TEXT, code_hash TEXT, attempts INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE telegram_links (telegram_user_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, verified_at TEXT NOT NULL);
CREATE INDEX telegram_links_ws ON telegram_links(workspace_id);
CREATE TABLE telegram_connections (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, owner_id TEXT NOT NULL, business_connection_id TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('active','disabled','revoked','disconnected')), is_enabled INTEGER NOT NULL, can_reply INTEGER NOT NULL, last_inbound_at TEXT, last_sync_at TEXT, last_error TEXT, created_at TEXT NOT NULL);
-- One Telegram account serves one workspace, and one workspace has one Telegram account.
CREATE UNIQUE INDEX telegram_connections_owner ON telegram_connections(owner_id) WHERE status <> 'disconnected';
CREATE UNIQUE INDEX telegram_connections_ws ON telegram_connections(workspace_id) WHERE status <> 'disconnected';
-- Seen before (or without) a verified link. Never shown to any workspace.
CREATE TABLE telegram_pending (business_connection_id TEXT PRIMARY KEY, telegram_user_id TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
-- Written in the same batch as the effect of an update, so a retry cannot apply twice.
CREATE TABLE telegram_updates (update_id INTEGER PRIMARY KEY, received_at TEXT NOT NULL);
-- Single-use operator tokens. Only someone with write access to this database can create one.
CREATE TABLE ops_tokens (token_hash TEXT PRIMARY KEY, action TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
