CREATE TABLE IF NOT EXISTS okx_demo_positions_history_versions (
  inst_id TEXT NOT NULL CHECK (inst_id IN ('BTC-USDT-SWAP','ETH-USDT-SWAP')),
  pos_id TEXT NOT NULL CHECK (length(pos_id) BETWEEN 1 AND 128),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  raw_json TEXT NOT NULL,
  PRIMARY KEY (inst_id, pos_id, updated_at)
);
CREATE INDEX IF NOT EXISTS idx_okx_demo_positions_history_versions_latest
  ON okx_demo_positions_history_versions(inst_id, pos_id, updated_at DESC);
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_versions_no_update
BEFORE UPDATE ON okx_demo_positions_history_versions
BEGIN SELECT RAISE(ABORT, 'positions history versions are append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_versions_no_delete
BEFORE DELETE ON okx_demo_positions_history_versions
BEGIN SELECT RAISE(ABORT, 'positions history versions are append-only'); END;

CREATE TABLE IF NOT EXISTS okx_demo_positions_history_refresh_state (
  stream_key TEXT PRIMARY KEY CHECK (stream_key IN (
    'okx_demo_positions_history:BTC-USDT-SWAP',
    'okx_demo_positions_history:ETH-USDT-SWAP'
  )),
  high_water_u_time TEXT NOT NULL CHECK (length(high_water_u_time) = 13),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE TABLE IF NOT EXISTS okx_demo_positions_history_refresh_audit (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_key TEXT NOT NULL CHECK (stream_key IN (
    'okx_demo_positions_history:BTC-USDT-SWAP',
    'okx_demo_positions_history:ETH-USDT-SWAP'
  )),
  high_water_u_time TEXT NOT NULL CHECK (length(high_water_u_time) = 13),
  committed_at INTEGER NOT NULL CHECK (committed_at >= 0),
  page_rows INTEGER NOT NULL CHECK (page_rows >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_refresh_audit_no_update
BEFORE UPDATE ON okx_demo_positions_history_refresh_audit
BEGIN SELECT RAISE(ABORT, 'positions history refresh audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_refresh_audit_no_delete
BEFORE DELETE ON okx_demo_positions_history_refresh_audit
BEGIN SELECT RAISE(ABORT, 'positions history refresh audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_refresh_state_no_delete
BEFORE DELETE ON okx_demo_positions_history_refresh_state
BEGIN SELECT RAISE(ABORT, 'positions history refresh state cannot be deleted'); END;
