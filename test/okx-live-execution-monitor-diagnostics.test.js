import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionMonitorDiagnosticsHandler } from "../src/okx-live-execution-monitor-diagnostics.js";

const token = "dedicated-preview-diagnostics-token".padEnd(48, "x");
const cronToken = "different-cron-token-must-never-authenticate".padEnd(48, "y");
const env = {
  OKX_LIVE_EXECUTION_MONITOR_DIAGNOSTICS_TOKEN: token,
  OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: cronToken,
  OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
  OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED: "false"
};
const request = (method = "GET", authorization = "Bearer " + token) =>
  new Request("https://monitor-preview.example.test/api/internal/live/execution/diagnostics", {
    method,
    headers: authorization ? { authorization } : {}
  });

test("read-only ledger diagnostics reject unauthenticated requests", async () => {
  let called = false;
  const handle = createOkxLiveExecutionMonitorDiagnosticsHandler({
    getLedger: () => { called = true; return {}; }
  });
  const response = await handle(request("GET", ""), env, {});
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
  assert.equal(called, false);
});

test("Cron credential cannot authenticate the diagnostics route", async () => {
  let called = false;
  const handle = createOkxLiveExecutionMonitorDiagnosticsHandler({
    getLedger: () => { called = true; return {}; }
  });
  const response = await handle(request("GET", "Bearer " + cronToken), env, {});
  assert.equal(response.status, 404);
  assert.equal(called, false);
});

test("diagnostics read only ledger getters while Cron remains disabled", async () => {
  const calls = [];
  const ledger = {
    async getExecutionFreeze() { calls.push("freeze"); return { frozen: false, reason: null }; },
    async getExecutionInitialEquityBaseline() { calls.push("baseline"); return null; },
    async getExecutionNextReconciliationAt() { calls.push("next"); return null; },
    async getExecutionStrategyImportStreams() {
      calls.push("streams");
      return [
        { streamKey: "okx_live_fills:BTC-USDT-SWAP", complete: true },
        { streamKey: "okx_live_fills:ETH-USDT-SWAP", complete: false }
      ];
    }
  };
  const handle = createOkxLiveExecutionMonitorDiagnosticsHandler({
    getLedger: () => ledger
  });
  const response = await handle(request(), env, {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "OK",
    mode: "live",
    readOnly: true,
    exchangeOrderWrites: false,
    cronEnabled: false,
    ledger: {
      reachable: true,
      frozen: false,
      initialEquityBaselinePresent: false,
      nextReconciliationScheduled: false,
      requiredPnlStreams: 4,
      completedPnlStreams: 1
    }
  });
  assert.deepEqual(calls.sort(), ["baseline", "freeze", "next", "streams"]);
});

test("diagnostics reject non-GET methods and never call the ledger", async () => {
  let called = false;
  const handle = createOkxLiveExecutionMonitorDiagnosticsHandler({
    getLedger: () => { called = true; return {}; }
  });
  const response = await handle(request("POST"), env, {});
  assert.equal(response.status, 405);
  assert.equal(called, false);
});

test("diagnostics fail closed when a required read method is missing", async () => {
  const handle = createOkxLiveExecutionMonitorDiagnosticsHandler({
    getLedger: () => ({ getExecutionFreeze() { return { frozen: false }; } })
  });
  const response = await handle(request(), env, {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    status: "FAILED",
    mode: "live",
    readOnly: true,
    exchangeOrderWrites: false,
    error: "LIVE_EXECUTION_LEDGER_DIAGNOSTICS_UNAVAILABLE"
  });
});
