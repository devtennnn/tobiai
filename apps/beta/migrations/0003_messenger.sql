-- One Facebook Page in the inbox. Additive only.
-- A workspace may only ask for the Page (claim). The binding itself is written by the operator, because registration is public.
CREATE TABLE messenger_claims (workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, code TEXT NOT NULL UNIQUE, requested_at TEXT NOT NULL);
CREATE TABLE messenger_pages (page_id TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE, display_name TEXT NOT NULL DEFAULT 'Facebook Page', status TEXT NOT NULL CHECK (status IN ('active','disabled','error')), last_inbound_at TEXT, last_sync_at TEXT, last_error TEXT, created_at TEXT NOT NULL);
-- Written in the same batch as the effect of an event, so a retry cannot apply twice.
CREATE TABLE messenger_events (event_key TEXT PRIMARY KEY, received_at TEXT NOT NULL);
