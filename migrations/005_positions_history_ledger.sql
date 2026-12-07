CREATE TABLE IF NOT EXISTS okx_demo_positions_history (
  inst_id TEXT NOT NULL CHECK (inst_id IN ('BTC-USDT-SWAP','ETH-USDT-SWAP')),
  pos_id TEXT NOT NULL CHECK (length(pos_id) BETWEEN 1 AND 128),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  raw_json TEXT NOT NULL,
  PRIMARY KEY (inst_id, pos_id)
);
CREATE INDEX IF NOT EXISTS idx_okx_demo_positions_history_time
  ON okx_demo_positions_history(inst_id, updated_at DESC, pos_id);
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_no_update
BEFORE UPDATE ON okx_demo_positions_history
BEGIN SELECT RAISE(ABORT, 'positions history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_no_delete
BEFORE DELETE ON okx_demo_positions_history
BEGIN SELECT RAISE(ABORT, 'positions history is append-only'); END;

CREATE TABLE IF NOT EXISTS okx_demo_positions_history_checkpoints (
  stream_key TEXT PRIMARY KEY CHECK (stream_key IN (
    'okx_demo_positions_history:BTC-USDT-SWAP',
    'okx_demo_positions_history:ETH-USDT-SWAP'
  )),
  cursor_u_time TEXT,
  complete INTEGER NOT NULL CHECK (complete IN (0,1)),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE TABLE IF NOT EXISTS okx_demo_positions_history_checkpoint_audit (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_key TEXT NOT NULL CHECK (stream_key IN (
    'okx_demo_positions_history:BTC-USDT-SWAP',
    'okx_demo_positions_history:ETH-USDT-SWAP'
  )),
  cursor_u_time TEXT,
  complete INTEGER NOT NULL CHECK (complete IN (0,1)),
  committed_at INTEGER NOT NULL CHECK (committed_at >= 0),
  page_rows INTEGER NOT NULL CHECK (page_rows >= 0),
  pages_committed INTEGER NOT NULL CHECK (pages_committed >= 0),
  rows_committed INTEGER NOT NULL CHECK (rows_committed >= 0)
);
CREATE INDEX IF NOT EXISTS idx_okx_demo_positions_history_audit
  ON okx_demo_positions_history_checkpoint_audit(stream_key, audit_id);
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_audit_no_update
BEFORE UPDATE ON okx_demo_positions_history_checkpoint_audit
BEGIN SELECT RAISE(ABORT, 'positions history checkpoint audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_audit_no_delete
BEFORE DELETE ON okx_demo_positions_history_checkpoint_audit
BEGIN SELECT RAISE(ABORT, 'positions history checkpoint audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS okx_demo_positions_history_checkpoint_no_delete
BEFORE DELETE ON okx_demo_positions_history_checkpoints
BEGIN SELECT RAISE(ABORT, 'positions history checkpoints cannot be deleted'); END;
