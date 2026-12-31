-- @deprecated Legacy ChatGPT Plan Inbox table; no longer referenced by backend routes or frontend sync.
-- Kept intact for existing D1 migration history (do not alter or drop without explicit approval).
CREATE TABLE IF NOT EXISTS chatgpt_plan_inbox (
  sync_id TEXT PRIMARY KEY NOT NULL,
  source_plan_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'imported', 'rejected')),
  created_at TEXT NOT NULL,
  imported_at TEXT,
  local_plan_id TEXT,
  saved_week_count INTEGER
);

CREATE INDEX IF NOT EXISTS idx_chatgpt_plan_inbox_status_created
ON chatgpt_plan_inbox(status, created_at);

CREATE INDEX IF NOT EXISTS idx_chatgpt_plan_inbox_source_plan
ON chatgpt_plan_inbox(source_plan_id);
