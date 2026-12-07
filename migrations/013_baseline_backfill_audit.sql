CREATE TABLE IF NOT EXISTS strategy_import_baseline_backfill_audit (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_key TEXT NOT NULL,
  previous_baseline_high_water_bill_id TEXT,
  recovered_baseline_high_water_bill_id TEXT NOT NULL CHECK(length(recovered_baseline_high_water_bill_id) BETWEEN 1 AND 24),
  source_cursor_bill_id TEXT,
  committed_at INTEGER NOT NULL CHECK(committed_at >= 0)
);
CREATE INDEX IF NOT EXISTS idx_strategy_import_baseline_backfill_audit_stream
  ON strategy_import_baseline_backfill_audit(stream_key, audit_id);
CREATE TRIGGER IF NOT EXISTS strategy_import_baseline_backfill_audit_no_update
BEFORE UPDATE ON strategy_import_baseline_backfill_audit
BEGIN SELECT RAISE(ABORT, 'baseline backfill audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS strategy_import_baseline_backfill_audit_no_delete
BEFORE DELETE ON strategy_import_baseline_backfill_audit
BEGIN SELECT RAISE(ABORT, 'baseline backfill audit is append-only'); END;
