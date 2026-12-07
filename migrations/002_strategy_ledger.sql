CREATE TABLE IF NOT EXISTS strategy_ledger_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN ('realized_pnl', 'equity_snapshot')),
  occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
  pnl_usdt REAL,
  equity_usdt REAL,
  source TEXT NOT NULL CHECK (length(source) > 0),
  source_ref TEXT NOT NULL CHECK (length(source_ref) > 0),
  details_json TEXT NOT NULL DEFAULT '{}',
  CHECK (
    (event_type = 'realized_pnl' AND pnl_usdt IS NOT NULL AND equity_usdt IS NULL)
    OR
    (event_type = 'equity_snapshot' AND pnl_usdt IS NULL AND equity_usdt > 0)
  )
);
CREATE INDEX IF NOT EXISTS idx_strategy_events_type_time
  ON strategy_ledger_events(event_type, occurred_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_strategy_events_source_ref
  ON strategy_ledger_events(event_type, source, source_ref);
CREATE TRIGGER IF NOT EXISTS strategy_events_no_update
BEFORE UPDATE ON strategy_ledger_events
BEGIN SELECT RAISE(ABORT, 'strategy ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS strategy_events_no_delete
BEFORE DELETE ON strategy_ledger_events
BEGIN SELECT RAISE(ABORT, 'strategy ledger is append-only'); END;
