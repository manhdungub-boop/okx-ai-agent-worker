import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { syncOkxDemoCashBalanceSnapshot } from "../src/okx-demo-cash-balance-snapshot.js";

const now = 1800000000000;
const response = (cashBal = "47.25", uTime = String(now - 1000)) => ({
  source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
  data: [{ details: [{ ccy: "USDT", cashBal, uTime }, { ccy: "BTC", cashBal: "1", uTime }] }]
});
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "okx-demo-cash-"));
  const filename = join(directory, "strategy.sqlite");
  return { directory, open: () => new SqliteStrategyLedger({ filename }) };
}

test("persists USDT cashBal snapshots append-only and survives SQLite reopen", async () => {
  const temp = setup();
  let ledger = temp.open();
  const accountClient = { getBalance: async () => response() };
  const first = await syncOkxDemoCashBalanceSnapshot({
    mode: "demo", accountClient, ledger, clock: () => now
  });
  assert.deepEqual(first, {
    appended: true, duplicate: false, snapshotId: `okx_demo_cash_balance:${now}`
  });
  const duplicate = await syncOkxDemoCashBalanceSnapshot({
    mode: "demo", accountClient, ledger, clock: () => now
  });
  assert.equal(duplicate.duplicate, true);
  assert.deepEqual(ledger.getCashBalanceSnapshots(), [{
    snapshotId: `okx_demo_cash_balance:${now}`,
    occurredAt: now, cashBalanceUsdt: 47.25,
    source: "OKX_DEMO_PRIVATE_REST", sourceRef: String(now - 1000),
    details: {
      currency: "USDT", accountingField: "details.USDT.cashBal",
      accountSnapshotTimestamp: now - 1000, observedAt: now, equityNotSubstituted: true
    }
  }]);
  ledger.close();
  ledger = temp.open();
  assert.equal(ledger.getCashBalanceSnapshots()[0].cashBalanceUsdt, 47.25);
  ledger.close();
  rmSync(temp.directory, { recursive: true, force: true });
});

test("rejects Live mode, untrusted responses, future timestamps and invalid cash balance", async () => {
  const temp = setup(); const ledger = temp.open();
  const client = value => ({ getBalance: async () => value });
  await assert.rejects(() => syncOkxDemoCashBalanceSnapshot({
    mode: "live", accountClient: client(response()), ledger, clock: () => now
  }), /DEMO_MODE_REQUIRED/);
  await assert.rejects(() => syncOkxDemoCashBalanceSnapshot({
    mode: "demo", accountClient: client({ ...response(), readOnly: false }), ledger, clock: () => now
  }), /UNTRUSTED_CASH_BALANCE_SNAPSHOT/);
  await assert.rejects(() => syncOkxDemoCashBalanceSnapshot({
    mode: "demo", accountClient: client(response("47", String(now + 1000))),
    ledger, clock: () => now
  }), /CASH_BALANCE_SNAPSHOT_TIMESTAMP_INVALID/);
  await assert.rejects(() => syncOkxDemoCashBalanceSnapshot({
    mode: "demo", accountClient: client(response("-1")), ledger, clock: () => now
  }), /USDT_CASH_BALANCE_INVALID/);
  ledger.close(); rmSync(temp.directory, { recursive: true, force: true });
});

test("cash snapshot rows are immutable and conflicting snapshot IDs are rejected", () => {
  const temp = setup(); const ledger = temp.open();
  const record = {
    snapshotId: "cash-1", occurredAt: now, cashBalanceUsdt: 10,
    source: "OKX_DEMO_PRIVATE_REST", sourceRef: String(now), details: { currency: "USDT" }
  };
  ledger.appendCashBalanceSnapshot(record);
  assert.throws(() => ledger.appendCashBalanceSnapshot({ ...record, cashBalanceUsdt: 11 }), /CASH_BALANCE_SNAPSHOT_ID_COLLISION/);
  assert.throws(() => ledger.getCashBalanceSnapshots({ limit: 0 }), /INVALID_CASH_BALANCE_SNAPSHOT_LIMIT/);
  ledger.close();
  const db = new DatabaseSync(join(temp.directory, "strategy.sqlite"));
  assert.throws(() => db.prepare("UPDATE okx_demo_cash_balance_snapshots SET cash_balance_usdt=0 WHERE snapshot_id='cash-1'").run());
  assert.throws(() => db.prepare("DELETE FROM okx_demo_cash_balance_snapshots WHERE snapshot_id='cash-1'").run());
  db.close(); rmSync(temp.directory, { recursive: true, force: true });
});
