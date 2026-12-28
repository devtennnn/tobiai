-- Facebook sign-in and the read-only Page access check. Additive only. No Facebook token is ever stored.
CREATE TABLE IF NOT EXISTS facebook_identities (facebook_user_id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, display_name TEXT NOT NULL DEFAULT '', linked_at TEXT NOT NULL);
-- One trip to Facebook and back, usable once and only in the browser that started it. purpose: login, link or pages.
CREATE TABLE IF NOT EXISTS facebook_states (state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, purpose TEXT NOT NULL CHECK (purpose IN ('login','link','pages')), user_id TEXT REFERENCES users(id) ON DELETE CASCADE, workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE, facebook_user_id TEXT, display_name TEXT, expires_at TEXT NOT NULL, used_at TEXT);
-- The latest answer from Facebook for one person in one workspace. It changes no connection.
CREATE TABLE IF NOT EXISTS facebook_page_checks (workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL CHECK (json_valid(data)), checked_at TEXT NOT NULL, PRIMARY KEY (workspace_id, user_id));
