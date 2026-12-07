import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { OkxDemoSnapshotLedger } from "../src/okx-demo-durable-object-ledger.js";

function createLedger() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...bindings) {
      const statement = db.prepare(query);
      if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) {
        return { toArray: () => statement.all(...bindings) };
      }
      statement.run(...bindings);
      return { toArray: () => [] };
    }
  };
  const ctx = { storage: { sql } };
  return { ledger: new OkxDemoSnapshotLedger(ctx, {}), db };
}

const equity = {
  eventId: "okx_demo_equity:1800000000000",
  occurredAt: 1800000000000,
  equityUsdt: 125.5,
  source: "okx_demo_account_position_risk",
  sourceRef: "1799999999000",
  details: { currency: "USDT", observedAt: 1800000000000 }
};
const cash = {
  snapshotId: "okx_demo_cash_balance:1800000000000",
  occurredAt: 1800000000000,
  cashBalanceUsdt: 100.25,
  source: "OKX_DEMO_PRIVATE_REST",
  sourceRef: "1799999999000",
  details: { currency: "USDT", observedAt: 1800000000000 }
};

test("Durable Object SQLite ledger appends and reads equity and cash snapshots", () => {
  const { ledger, db } = createLedger();
  try {
    assert.deepEqual(ledger.appendEquitySnapshot(equity), {
      appended: true, duplicate: false, eventId: equity.eventId
    });
    assert.deepEqual(ledger.appendCashBalanceSnapshot(cash), {
      appended: true, duplicate: false, snapshotId: cash.snapshotId
    });
    assert.equal(ledger.getEquitySnapshots()[0].equityUsdt, 125.5);
    assert.equal(ledger.getCashBalanceSnapshots()[0].cashBalanceUsdt, 100.25);
    assert.deepEqual(ledger.getLatestSnapshotTimes(), {
      equitySnapshotAt: equity.occurredAt,
      cashBalanceSnapshotAt: cash.occurredAt
    });
  } finally { db.close(); }
});

test("Durable Object ledger is idempotent for exact duplicates and rejects ID collisions", () => {
  const { ledger, db } = createLedger();
  try {
    ledger.appendEquitySnapshot(equity);
    assert.equal(ledger.appendEquitySnapshot(equity).duplicate, true);
    assert.throws(() => ledger.appendEquitySnapshot({ ...equity, equityUsdt: 126 }), /LEDGER_EVENT_ID_COLLISION/);
    ledger.appendCashBalanceSnapshot(cash);
    assert.equal(ledger.appendCashBalanceSnapshot(cash).duplicate, true);
    assert.throws(() => ledger.appendCashBalanceSnapshot({ ...cash, cashBalanceUsdt: 101 }), /CASH_BALANCE_SNAPSHOT_ID_COLLISION/);
  } finally { db.close(); }
});

test("Durable Object ledger rejects invalid provenance, values and ranges", () => {
  const { ledger, db } = createLedger();
  try {
    assert.throws(() => ledger.appendEquitySnapshot({ ...equity, source: "OKX_LIVE" }), /INVALID_EQUITY_SNAPSHOT/);
    assert.throws(() => ledger.appendEquitySnapshot({ ...equity, equityUsdt: 0 }), /INVALID_EQUITY_SNAPSHOT/);
    assert.throws(() => ledger.appendCashBalanceSnapshot({ ...cash, source: "OKX_LIVE" }), /INVALID_CASH_BALANCE_SNAPSHOT/);
    assert.throws(() => ledger.appendCashBalanceSnapshot({ ...cash, cashBalanceUsdt: -1 }), /INVALID_CASH_BALANCE_SNAPSHOT/);
    assert.throws(() => ledger.getCashBalanceSnapshots({ limit: 0 }), /INVALID_CASH_BALANCE_SNAPSHOT_RANGE/);
    assert.throws(() => ledger.getEquitySnapshots({ from: 10, to: 1 }), /INVALID_EQUITY_SNAPSHOT_RANGE/);
  } finally { db.close(); }
});

test("SQLite triggers make both snapshot streams append-only", () => {
  const { ledger, db } = createLedger();
  try {
    ledger.appendEquitySnapshot(equity);
    ledger.appendCashBalanceSnapshot(cash);
    assert.throws(() => db.prepare("UPDATE okx_demo_equity_snapshots SET equity_usdt = 1").run(), /append-only/);
    assert.throws(() => db.prepare("DELETE FROM okx_demo_equity_snapshots").run(), /append-only/);
    assert.throws(() => db.prepare("UPDATE okx_demo_cash_balance_snapshots SET cash_balance_usdt = 1").run(), /append-only/);
    assert.throws(() => db.prepare("DELETE FROM okx_demo_cash_balance_snapshots").run(), /append-only/);
  } finally { db.close(); }
});

test("Durable Object ledger data survives reopening the same SQLite database", () => {
  const db = new DatabaseSync(":memory:");
  const sql = { exec(query, ...bindings) {
    const statement = db.prepare(query);
    if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return { toArray: () => statement.all(...bindings) };
    statement.run(...bindings); return { toArray: () => [] };
  }};
  const first = new OkxDemoSnapshotLedger({ storage: { sql } }, {});
  first.appendEquitySnapshot(equity);
  first.appendCashBalanceSnapshot(cash);
  const second = new OkxDemoSnapshotLedger({ storage: { sql } }, {});
  assert.equal(second.getEquitySnapshots().length, 1);
  assert.equal(second.getCashBalanceSnapshots().length, 1);
  db.close();
});


test("Durable scheduler lease is single-flight, expires, and only owner can release", () => {
  const { ledger, db } = createLedger();
  try {
    const first = ledger.claimSnapshotRun({ token: "owner-a", now: 1800000000000, leaseMs: 30000 });
    assert.equal(first.claimed, true);
    const second = ledger.claimSnapshotRun({ token: "owner-b", now: 1800000001000, leaseMs: 30000 });
    assert.equal(second.claimed, false);
    assert.equal(ledger.releaseSnapshotRun({ token: "owner-b" }), false);
    assert.equal(ledger.claimSnapshotRun({ token: "owner-b", now: 1800000031000, leaseMs: 30000 }).claimed, true);
    assert.equal(ledger.releaseSnapshotRun({ token: "owner-a" }), false);
    assert.equal(ledger.releaseSnapshotRun({ token: "owner-b" }), true);
  } finally { db.close(); }
});

test("Durable scheduler lease rejects invalid tokens and lease windows", () => {
  const { ledger, db } = createLedger();
  try {
    assert.throws(() => ledger.claimSnapshotRun({ token: "", now: 1800000000000 }), /INVALID_SNAPSHOT_RUN_LEASE/);
    assert.throws(() => ledger.claimSnapshotRun({ token: "a", now: 1800000000000, leaseMs: 1000 }), /INVALID_SNAPSHOT_RUN_LEASE/);
    assert.throws(() => ledger.releaseSnapshotRun({ token: "" }), /INVALID_SNAPSHOT_RUN_TOKEN/);
  } finally { db.close(); }
});
