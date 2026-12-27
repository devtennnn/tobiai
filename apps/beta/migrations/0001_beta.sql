-- TOB AI free beta on Cloudflare D1. Test data only: no provider tokens, no real customer channels.
CREATE TABLE users (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL DEFAULT '', locale TEXT NOT NULL DEFAULT 'km', created_at TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL);
CREATE INDEX sessions_user ON sessions(user_id);
-- version makes every change to a workspace all-or-nothing: a stale writer violates NOT NULL and its whole batch rolls back.
CREATE TABLE workspaces (id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1, deletion_requested_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE members (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('owner','admin','staff')), PRIMARY KEY (workspace_id, user_id));
CREATE INDEX members_user ON members(user_id);
CREATE TABLE entities (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('workspace','agent','meta','faq','product','contact','conversation','message','order')),
  id TEXT NOT NULL, parent_id TEXT, pos INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL CHECK (json_valid(data)), PRIMARY KEY (workspace_id, kind, id)) WITHOUT ROWID;
CREATE TABLE rate_limits (key TEXT PRIMARY KEY, window INTEGER NOT NULL, count INTEGER NOT NULL);
