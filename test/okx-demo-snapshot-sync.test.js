import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { syncOkxDemoReadOnlySnapshots } from "../src/okx-demo-snapshot-sync.js";

const now = 1800000000000;
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "okx-demo-snapshot-sync-"));
  const filename = join(directory, "strategy.sqlite");
  return { directory, open: () => new SqliteStrategyLedger({ filename }) };
}

test("captures equity and cash snapshots through independent Demo read-only endpoints", async () => {
  const temp = setup(); const ledger = temp.open();
  const calls = [];
  const accountClient = {
    getBalance: async () => {
      calls.push("balance");
      return {
        source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [{ details: [{ ccy: "USDT", cashBal: "49.5", uTime: String(now - 1000) }] }]
      };
    },
    getAccountPositionRisk: async () => {
      calls.push("equity");
      return {
        source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [{ ts: String(now - 1000), balData: [{ ccy: "USDT", eq: "50" }], posData: [] }]
      };
    }
  };
  const report = await syncOkxDemoReadOnlySnapshots({
    mode: "demo", accountClient, ledger, clock: () => now
  });
  assert.deepEqual(calls.sort(), ["balance", "equity"]);
  assert.equal(report.mode, "demo");
  assert.equal(report.readOnly, true);
  assert.equal(report.mutatesLedger, true);
  assert.equal(report.orderExecution, false);
  assert.equal(report.riskEngineEligible, false);
  assert.equal(report.equity.status, "CAPTURED");
  assert.equal(report.cashBalance.status, "CAPTURED");
  assert.equal(ledger.getEvents({ eventType: "equity_snapshot" }).length, 1);
  assert.equal(ledger.getCashBalanceSnapshots().length, 1);
  ledger.close(); rmSync(temp.directory, { recursive: true, force: true });
});

test("reports partial capture when one read-only endpoint fails without hiding the other result", async () => {
  const temp = setup(); const ledger = temp.open();
  const report = await syncOkxDemoReadOnlySnapshots({
    mode: "demo", ledger, clock: () => now,
    accountClient: {
      getBalance: async () => { throw new Error("BALANCE_ENDPOINT_UNAVAILABLE"); },
      getAccountPositionRisk: async () => ({
        source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true,
        data: [{ ts: String(now - 1000), balData: [{ ccy: "USDT", eq: "50" }], posData: [] }]
      })
    }
  });
  assert.equal(report.equity.status, "CAPTURED");
  assert.equal(report.cashBalance.status, "ATTENTION_REQUIRED");
  assert.equal(report.cashBalance.errorCode, "BALANCE_ENDPOINT_UNAVAILABLE");
  assert.equal(ledger.getEvents({ eventType: "equity_snapshot" }).length, 1);
  assert.equal(ledger.getCashBalanceSnapshots().length, 0);
  ledger.close(); rmSync(temp.directory, { recursive: true, force: true });
});

test("rejects Live mode before making any exchange call", async () => {
  let called = false;
  await assert.rejects(() => syncOkxDemoReadOnlySnapshots({
    mode: "live", accountClient: { getBalance: async () => { called = true; } },
    ledger: {}, clock: () => now
  }), /DEMO_MODE_REQUIRED/);
  assert.equal(called, false);
});
