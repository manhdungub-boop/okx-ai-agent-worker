CREATE TABLE IF NOT EXISTS strategy_import_baseline_high_water (
  stream_key TEXT PRIMARY KEY REFERENCES strategy_import_checkpoints(stream_key),
  bill_id TEXT NOT NULL CHECK (length(bill_id) BETWEEN 1 AND 24)
);
CREATE TRIGGER IF NOT EXISTS strategy_import_baseline_high_water_no_update
BEFORE UPDATE ON strategy_import_baseline_high_water
BEGIN SELECT RAISE(ABORT,'baseline high-water is immutable'); END;
CREATE TRIGGER IF NOT EXISTS strategy_import_baseline_high_water_no_delete
BEFORE DELETE ON strategy_import_baseline_high_water
BEGIN SELECT RAISE(ABORT,'baseline high-water is immutable'); END;
