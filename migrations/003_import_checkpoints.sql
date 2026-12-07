CREATE TABLE IF NOT EXISTS strategy_import_checkpoints (
  stream_key TEXT PRIMARY KEY CHECK (length(stream_key) > 0),
  cursor_bill_id TEXT,
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE TABLE IF NOT EXISTS strategy_import_checkpoint_audit (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_key TEXT NOT NULL,
  cursor_bill_id TEXT,
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
  committed_at INTEGER NOT NULL CHECK (committed_at >= 0),
  page_rows INTEGER NOT NULL CHECK (page_rows >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE INDEX IF NOT EXISTS idx_import_checkpoint_audit_stream
  ON strategy_import_checkpoint_audit(stream_key, audit_id);
CREATE TRIGGER IF NOT EXISTS strategy_import_checkpoint_audit_no_update
BEFORE UPDATE ON strategy_import_checkpoint_audit
BEGIN SELECT RAISE(ABORT, 'import checkpoint audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS strategy_import_checkpoint_audit_no_delete
BEFORE DELETE ON strategy_import_checkpoint_audit
BEGIN SELECT RAISE(ABORT, 'import checkpoint audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS strategy_import_checkpoint_no_delete
BEFORE DELETE ON strategy_import_checkpoints
BEGIN SELECT RAISE(ABORT, 'import checkpoints cannot be deleted'); END;
