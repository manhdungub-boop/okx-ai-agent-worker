CREATE TABLE IF NOT EXISTS okx_demo_cash_balance_snapshots (
  snapshot_id TEXT PRIMARY KEY CHECK (length(snapshot_id) BETWEEN 1 AND 128),
  occurred_at INTEGER NOT NULL CHECK (occurred_at > 0),
  cash_balance_usdt REAL NOT NULL,
  source TEXT NOT NULL CHECK (source = 'OKX_DEMO_PRIVATE_REST'),
  source_ref TEXT NOT NULL CHECK (length(source_ref) > 0),
  details_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_okx_demo_cash_snapshots_time
  ON okx_demo_cash_balance_snapshots(occurred_at, snapshot_id);
CREATE TRIGGER IF NOT EXISTS okx_demo_cash_snapshots_no_update
BEFORE UPDATE ON okx_demo_cash_balance_snapshots
BEGIN SELECT RAISE(ABORT, 'Demo cash snapshots are append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_cash_snapshots_no_delete
BEFORE DELETE ON okx_demo_cash_balance_snapshots
BEGIN SELECT RAISE(ABORT, 'Demo cash snapshots are append-only'); END;
