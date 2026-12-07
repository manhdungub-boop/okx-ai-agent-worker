CREATE TABLE IF NOT EXISTS okx_demo_incremental_refresh_state (
  stream_key TEXT PRIMARY KEY CHECK (
    stream_key IN (
      'okx_demo_fills:BTC-USDT-SWAP','okx_demo_fills:ETH-USDT-SWAP',
      'okx_demo_funding:BTC-USDT-SWAP','okx_demo_funding:ETH-USDT-SWAP',
      'okx_demo_account_bills:USDT'
    )
  ),
  last_successful_high_water_bill_id TEXT NOT NULL CHECK (length(last_successful_high_water_bill_id) BETWEEN 1 AND 24),
  target_high_water_bill_id TEXT,
  in_progress_after_bill_id TEXT,
  cycle_max_bill_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('RUNNING','COMPLETE','HISTORY_GAP')),
  cycle_started_at INTEGER NOT NULL CHECK (cycle_started_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE TABLE IF NOT EXISTS okx_demo_incremental_refresh_audit (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_key TEXT NOT NULL,
  cursor_bill_id TEXT,
  target_high_water_bill_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RUNNING','COMPLETE','HISTORY_GAP')),
  committed_at INTEGER NOT NULL CHECK (committed_at >= 0),
  page_rows INTEGER NOT NULL CHECK (page_rows >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE INDEX IF NOT EXISTS idx_okx_demo_incremental_audit_stream
  ON okx_demo_incremental_refresh_audit(stream_key,audit_id);
CREATE TRIGGER IF NOT EXISTS okx_demo_incremental_audit_no_update
BEFORE UPDATE ON okx_demo_incremental_refresh_audit
BEGIN SELECT RAISE(ABORT,'incremental refresh audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_incremental_audit_no_delete
BEFORE DELETE ON okx_demo_incremental_refresh_audit
BEGIN SELECT RAISE(ABORT,'incremental refresh audit is append-only'); END;
