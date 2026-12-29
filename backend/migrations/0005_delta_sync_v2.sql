-- Row-level incremental delta sync log (P2-4)
-- Complements full R2 SQLite snapshot checkpoints with lightweight per-row
-- change logs so concurrent edits across devices can merge without full overwrites.

CREATE TABLE IF NOT EXISTS sync_delta_ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  sync_key_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  op_type TEXT NOT NULL CHECK (op_type IN ('upsert', 'delete')),
  payload_json TEXT,
  updated_at TEXT NOT NULL,
  client_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (sync_key_id) REFERENCES sync_keys(id)
);

CREATE INDEX IF NOT EXISTS idx_sync_delta_ops_key_seq
  ON sync_delta_ops(sync_key_id, seq ASC);

CREATE INDEX IF NOT EXISTS idx_sync_delta_ops_key_table_row
  ON sync_delta_ops(sync_key_id, table_name, row_id);
