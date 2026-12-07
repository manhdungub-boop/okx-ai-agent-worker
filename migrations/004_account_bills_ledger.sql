CREATE TABLE IF NOT EXISTS okx_demo_account_bills (
  bill_id TEXT PRIMARY KEY CHECK (length(bill_id) BETWEEN 1 AND 24),
  occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
  bill_type TEXT NOT NULL CHECK (length(bill_type) > 0),
  bill_sub_type TEXT NOT NULL CHECK (length(bill_sub_type) > 0),
  balance_change_usdt REAL NOT NULL,
  raw_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_okx_demo_account_bills_time
  ON okx_demo_account_bills(occurred_at, bill_id);
CREATE INDEX IF NOT EXISTS idx_okx_demo_account_bills_type
  ON okx_demo_account_bills(bill_type, bill_sub_type, occurred_at);
CREATE TRIGGER IF NOT EXISTS okx_demo_account_bills_no_update
BEFORE UPDATE ON okx_demo_account_bills
BEGIN SELECT RAISE(ABORT, 'account bills ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_account_bills_no_delete
BEFORE DELETE ON okx_demo_account_bills
BEGIN SELECT RAISE(ABORT, 'account bills ledger is append-only'); END;

CREATE TABLE IF NOT EXISTS okx_demo_account_bills_checkpoints (
  stream_key TEXT PRIMARY KEY CHECK (stream_key = 'okx_demo_account_bills:USDT'),
  cursor_bill_id TEXT,
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE TABLE IF NOT EXISTS okx_demo_account_bills_checkpoint_audit (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_key TEXT NOT NULL CHECK (stream_key = 'okx_demo_account_bills:USDT'),
  cursor_bill_id TEXT,
  complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
  committed_at INTEGER NOT NULL CHECK (committed_at >= 0),
  page_rows INTEGER NOT NULL CHECK (page_rows >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE INDEX IF NOT EXISTS idx_okx_demo_account_bills_audit
  ON okx_demo_account_bills_checkpoint_audit(stream_key, audit_id);
CREATE TRIGGER IF NOT EXISTS okx_demo_account_bills_audit_no_update
BEFORE UPDATE ON okx_demo_account_bills_checkpoint_audit
BEGIN SELECT RAISE(ABORT, 'account bills checkpoint audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_account_bills_audit_no_delete
BEFORE DELETE ON okx_demo_account_bills_checkpoint_audit
BEGIN SELECT RAISE(ABORT, 'account bills checkpoint audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_account_bills_checkpoint_no_delete
BEFORE DELETE ON okx_demo_account_bills_checkpoints
BEGIN SELECT RAISE(ABORT, 'account bills checkpoints cannot be deleted'); END;
