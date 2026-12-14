import test from "node:test";
import assert from "node:assert/strict";
import { runOkxLiveAccountingCron } from "../src/okx-live-accounting-cron.js";

const now = 1800000000000;
test("Live accounting Cron is inert unless explicitly enabled", async () => {
  const result = await runOkxLiveAccountingCron({ OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1" }, () => now);
  assert.deepEqual(result, { status: "DISABLED", mode: "live", readOnly: true, exchangeOrderWrites: false });
});
test("Live accounting Cron rejects a non-preview execution scope", async () => {
  await assert.rejects(() => runOkxLiveAccountingCron({ OKX_LIVE_ACCOUNTING_CRON_ENABLED: "true", OKX_LIVE_EXECUTION_SCOPE_ID: "production" }, () => now), /LIVE_EXECUTION_SCOPE_REQUIRED/);
});
test("Live accounting Cron requires its dedicated reviewer ledger", async () => {
  await assert.rejects(() => runOkxLiveAccountingCron({ OKX_LIVE_ACCOUNTING_CRON_ENABLED: "true", OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1" }, () => now), /LIVE_REVIEWER_LEDGER_REQUIRED/);
});
test("Live accounting Cron fails closed before exchange access when Live credentials are absent", async () => {
  const stub = new Proxy({}, { get: (_target, key) => {
    if (typeof key !== "string") return undefined;
    return async () => key === "getExecutionFreeze" ? { frozen: true } : key === "getExecutionStrategyImportStreams" ? [] : null;
  }});
  const result = await runOkxLiveAccountingCron({
    OKX_LIVE_ACCOUNTING_CRON_ENABLED: "true", OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
    OKX_LIVE_REVIEWER_LEDGER: {},
    OKX_LIVE_INTERNAL_RPC_SECRET: "INTERNAL_RPC_CAPABILITY_FOR_TESTS_0123456789ABCDEF",
  }, () => now, stub);
  assert.equal(result.status, "FAILED");
  assert.equal(result.httpStatus, 503);
  assert.equal(result.error, "LIVE_ACCOUNTING_UNAVAILABLE");
  assert.equal(result.diagnosticCode, "LIVE_CREDENTIALS_MISSING");
  assert.equal(result.exchangeOrderWrites, false);
});
