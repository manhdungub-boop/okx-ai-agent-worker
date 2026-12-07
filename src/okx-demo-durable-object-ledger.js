const SOURCE = "OKX_DEMO_PRIVATE_REST";
const MAX_DETAILS_BYTES = 8192;
const validText = value => typeof value === "string" && value.trim().length > 0;
const validTime = value => Number.isSafeInteger(value) && value > 0;
const validFinite = value => typeof value === "number" && Number.isFinite(value);

function fail(code) { throw new Error(code); }
function safeDetails(value) {
  if (value === undefined) return "{}";
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_LEDGER_DETAILS");
  const json = JSON.stringify(value);
  if (typeof json !== "string" || new TextEncoder().encode(json).byteLength > MAX_DETAILS_BYTES) {
    fail("INVALID_LEDGER_DETAILS");
  }
  return json;
}
function rows(cursor) {
  if (!cursor || typeof cursor.toArray !== "function") fail("DO_SQL_CURSOR_INVALID");
  return cursor.toArray();
}

/**
 * Dedicated SQLite-backed Durable Object ledger for OKX Demo snapshots only.
 * The Worker must bind this class in a NEW isolated Preview namespace.
 * No exchange credentials or network calls belong in this storage object.
 */
export class OkxDemoSnapshotLedger {
  constructor(ctx, env) {
    if (!ctx?.storage?.sql || typeof ctx.storage.sql.exec !== "function") {
      fail("DO_SQLITE_STORAGE_REQUIRED");
    }
    this.ctx = ctx;
    this.env = env;
    const schema = [
      "CREATE TABLE IF NOT EXISTS okx_demo_equity_snapshots (event_id TEXT PRIMARY KEY CHECK(length(event_id) BETWEEN 1 AND 128), occurred_at INTEGER NOT NULL CHECK(occurred_at > 0), equity_usdt REAL NOT NULL CHECK(equity_usdt > 0), source TEXT NOT NULL CHECK(source = 'okx_demo_account_position_risk'), source_ref TEXT NOT NULL CHECK(length(source_ref) > 0), details_json TEXT NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_okx_demo_equity_time ON okx_demo_equity_snapshots(occurred_at, event_id)",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_equity_no_update BEFORE UPDATE ON okx_demo_equity_snapshots BEGIN SELECT RAISE(ABORT, 'Demo equity snapshots are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_equity_no_delete BEFORE DELETE ON okx_demo_equity_snapshots BEGIN SELECT RAISE(ABORT, 'Demo equity snapshots are append-only'); END",
      "CREATE TABLE IF NOT EXISTS okx_demo_cash_balance_snapshots (snapshot_id TEXT PRIMARY KEY CHECK(length(snapshot_id) BETWEEN 1 AND 128), occurred_at INTEGER NOT NULL CHECK(occurred_at > 0), cash_balance_usdt REAL NOT NULL CHECK(cash_balance_usdt >= 0), source TEXT NOT NULL CHECK(source = 'OKX_DEMO_PRIVATE_REST'), source_ref TEXT NOT NULL CHECK(length(source_ref) > 0), details_json TEXT NOT NULL)",
      "CREATE INDEX IF NOT EXISTS idx_okx_demo_cash_time ON okx_demo_cash_balance_snapshots(occurred_at, snapshot_id)",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_cash_no_update BEFORE UPDATE ON okx_demo_cash_balance_snapshots BEGIN SELECT RAISE(ABORT, 'Demo cash snapshots are append-only'); END",
      "CREATE TRIGGER IF NOT EXISTS okx_demo_cash_no_delete BEFORE DELETE ON okx_demo_cash_balance_snapshots BEGIN SELECT RAISE(ABORT, 'Demo cash snapshots are append-only'); END",
      "CREATE TABLE IF NOT EXISTS okx_demo_scheduler_lock (lock_name TEXT PRIMARY KEY, token TEXT NOT NULL, lease_until INTEGER NOT NULL CHECK(lease_until > 0))"
    ];
    for (const statement of schema) ctx.storage.sql.exec(statement);
  }

  appendEquitySnapshot({ eventId, occurredAt, equityUsdt, source, sourceRef, details } = {}) {
    if (!validText(eventId) || eventId.length > 128 || !validTime(occurredAt) ||
        !validFinite(equityUsdt) || equityUsdt <= 0 ||
        source !== "okx_demo_account_position_risk" || !validText(sourceRef)) {
      fail("INVALID_EQUITY_SNAPSHOT");
    }
    const detailsJson = safeDetails(details);
    const sql = this.ctx.storage.sql;
    const prior = rows(sql.exec(
      "SELECT * FROM okx_demo_equity_snapshots WHERE event_id = ?", eventId
    ))[0];
    if (prior) {
      const same = prior.occurred_at === occurredAt && prior.equity_usdt === equityUsdt &&
        prior.source === source && prior.source_ref === sourceRef && prior.details_json === detailsJson;
      if (!same) fail("LEDGER_EVENT_ID_COLLISION");
      return Object.freeze({ appended: false, duplicate: true, eventId });
    }
    sql.exec(
      "INSERT INTO okx_demo_equity_snapshots (event_id, occurred_at, equity_usdt, source, source_ref, details_json) VALUES (?, ?, ?, ?, ?, ?)",
      eventId, occurredAt, equityUsdt, source, sourceRef, detailsJson
    );
    return Object.freeze({ appended: true, duplicate: false, eventId });
  }

  appendCashBalanceSnapshot({ snapshotId, occurredAt, cashBalanceUsdt, source = SOURCE, sourceRef, details } = {}) {
    if (!validText(snapshotId) || snapshotId.length > 128 || !validTime(occurredAt) ||
        !validFinite(cashBalanceUsdt) || cashBalanceUsdt < 0 ||
        source !== SOURCE || !validText(sourceRef)) fail("INVALID_CASH_BALANCE_SNAPSHOT");
    const detailsJson = safeDetails(details);
    const sql = this.ctx.storage.sql;
    const prior = rows(sql.exec(
      "SELECT * FROM okx_demo_cash_balance_snapshots WHERE snapshot_id = ?", snapshotId
    ))[0];
    if (prior) {
      const same = prior.occurred_at === occurredAt && prior.cash_balance_usdt === cashBalanceUsdt &&
        prior.source === source && prior.source_ref === sourceRef && prior.details_json === detailsJson;
      if (!same) fail("CASH_BALANCE_SNAPSHOT_ID_COLLISION");
      return Object.freeze({ appended: false, duplicate: true, snapshotId });
    }
    sql.exec(
      "INSERT INTO okx_demo_cash_balance_snapshots (snapshot_id, occurred_at, cash_balance_usdt, source, source_ref, details_json) VALUES (?, ?, ?, ?, ?, ?)",
      snapshotId, occurredAt, cashBalanceUsdt, source, sourceRef, detailsJson
    );
    return Object.freeze({ appended: true, duplicate: false, snapshotId });
  }

  getCashBalanceSnapshots({ from, to, limit = 1000 } = {}) {
    if (from !== undefined && (!Number.isSafeInteger(from) || from < 0) ||
        to !== undefined && (!Number.isSafeInteger(to) || to < 0) ||
        from !== undefined && to !== undefined && from > to ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 10000) {
      fail("INVALID_CASH_BALANCE_SNAPSHOT_RANGE");
    }
    const clauses = [], params = [];
    if (from !== undefined) { clauses.push("occurred_at >= ?"); params.push(from); }
    if (to !== undefined) { clauses.push("occurred_at <= ?"); params.push(to); }
    params.push(limit);
    const query = "SELECT * FROM okx_demo_cash_balance_snapshots" +
      (clauses.length ? " WHERE " + clauses.join(" AND ") : "") +
      " ORDER BY occurred_at, snapshot_id LIMIT ?";
    return rows(this.ctx.storage.sql.exec(query, ...params)).map(row => ({
      snapshotId: row.snapshot_id, occurredAt: row.occurred_at,
      cashBalanceUsdt: row.cash_balance_usdt, source: row.source,
      sourceRef: row.source_ref, details: JSON.parse(row.details_json)
    }));
  }

  getEquitySnapshots({ from, to, limit = 1000 } = {}) {
    if (from !== undefined && (!Number.isSafeInteger(from) || from < 0) ||
        to !== undefined && (!Number.isSafeInteger(to) || to < 0) ||
        from !== undefined && to !== undefined && from > to ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 10000) {
      fail("INVALID_EQUITY_SNAPSHOT_RANGE");
    }
    const clauses = [], params = [];
    if (from !== undefined) { clauses.push("occurred_at >= ?"); params.push(from); }
    if (to !== undefined) { clauses.push("occurred_at <= ?"); params.push(to); }
    params.push(limit);
    const query = "SELECT * FROM okx_demo_equity_snapshots" +
      (clauses.length ? " WHERE " + clauses.join(" AND ") : "") +
      " ORDER BY occurred_at, event_id LIMIT ?";
    return rows(this.ctx.storage.sql.exec(query, ...params)).map(row => ({
      eventId: row.event_id, eventType: "equity_snapshot", occurredAt: row.occurred_at,
      equityUsdt: row.equity_usdt, source: row.source, sourceRef: row.source_ref,
      details: JSON.parse(row.details_json)
    }));
  }

  getEvents({ eventType } = {}) {
    if (eventType !== undefined && eventType !== "equity_snapshot") fail("INVALID_LEDGER_EVENT_TYPE");
    return this.getEquitySnapshots().map(row => ({
      eventId: row.eventId, eventType: "equity_snapshot", occurredAt: row.occurredAt,
      pnlUsdt: null, equityUsdt: row.equityUsdt, source: row.source,
      sourceRef: row.sourceRef, details: row.details
    }));
  }

  claimSnapshotRun({ token, now, leaseMs = 30000 } = {}) {
    if (!validText(token) || token.length > 128 || !validTime(now) ||
        !Number.isSafeInteger(leaseMs) || leaseMs < 5000 || leaseMs > 120000) {
      fail("INVALID_SNAPSHOT_RUN_LEASE");
    }
    const sql = this.ctx.storage.sql;
    const current = rows(sql.exec(
      "SELECT token, lease_until FROM okx_demo_scheduler_lock WHERE lock_name = ?",
      "snapshot_sync"
    ))[0];
    if (current && current.lease_until > now) {
      return Object.freeze({ claimed: false, leaseUntil: current.lease_until });
    }
    const leaseUntil = now + leaseMs;
    if (!Number.isSafeInteger(leaseUntil)) fail("INVALID_SNAPSHOT_RUN_LEASE");
    sql.exec(
      "INSERT INTO okx_demo_scheduler_lock (lock_name, token, lease_until) VALUES (?, ?, ?) ON CONFLICT(lock_name) DO UPDATE SET token = excluded.token, lease_until = excluded.lease_until",
      "snapshot_sync", token, leaseUntil
    );
    return Object.freeze({ claimed: true, leaseUntil });
  }

  releaseSnapshotRun({ token } = {}) {
    if (!validText(token) || token.length > 128) fail("INVALID_SNAPSHOT_RUN_TOKEN");
    const sql = this.ctx.storage.sql;
    const current = rows(sql.exec(
      "SELECT token FROM okx_demo_scheduler_lock WHERE lock_name = ?",
      "snapshot_sync"
    ))[0];
    if (!current || current.token !== token) return false;
    sql.exec("DELETE FROM okx_demo_scheduler_lock WHERE lock_name = ?", "snapshot_sync");
    return true;
  }

  getLatestSnapshotTimes() {
    const equity = rows(this.ctx.storage.sql.exec(
      "SELECT occurred_at FROM okx_demo_equity_snapshots ORDER BY occurred_at DESC, event_id DESC LIMIT 1"
    ))[0];
    const cash = rows(this.ctx.storage.sql.exec(
      "SELECT occurred_at FROM okx_demo_cash_balance_snapshots ORDER BY occurred_at DESC, snapshot_id DESC LIMIT 1"
    ))[0];
    return Object.freeze({
      equitySnapshotAt: equity?.occurred_at ?? null,
      cashBalanceSnapshotAt: cash?.occurred_at ?? null
    });
  }
}
