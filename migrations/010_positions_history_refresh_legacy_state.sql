-- Preserve the last known-good legacy refresh watermark when introducing
-- the durable refresh-cycle state machine. This migration is additive and
-- idempotent: legacy state and audit rows are never updated or deleted.
CREATE TABLE IF NOT EXISTS okx_demo_positions_history_refresh_cycles (
  stream_key TEXT PRIMARY KEY CHECK (stream_key IN (
    'okx_demo_positions_history:BTC-USDT-SWAP',
    'okx_demo_positions_history:ETH-USDT-SWAP'
  )),
  high_water_u_time TEXT NOT NULL CHECK (length(high_water_u_time)=13),
  updated_at INTEGER NOT NULL CHECK (updated_at>=0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed>=0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed>=0),
  last_successful_high_water_u_time TEXT NOT NULL CHECK (length(last_successful_high_water_u_time)=13),
  target_high_water_u_time TEXT,
  in_progress_after_u_time TEXT,
  cycle_max_u_time TEXT,
  status TEXT NOT NULL CHECK (status IN ('RUNNING','COMPLETE','HISTORY_GAP')),
  cycle_started_at INTEGER NOT NULL CHECK (cycle_started_at>=0)
);

-- A legacy refresh-state row represents the previously committed watermark.
-- Seed it as a completed cycle; never infer success from MAX(updated_at) alone.
INSERT INTO okx_demo_positions_history_refresh_cycles (
  stream_key, high_water_u_time, updated_at, pages_committed, rows_committed,
  last_successful_high_water_u_time, target_high_water_u_time,
  in_progress_after_u_time, cycle_max_u_time, status, cycle_started_at
)
SELECT
  stream_key, high_water_u_time, updated_at, pages_committed, rows_committed,
  high_water_u_time, NULL, NULL, NULL, 'COMPLETE', updated_at
FROM okx_demo_positions_history_refresh_state
WHERE 1
ON CONFLICT(stream_key) DO NOTHING;
