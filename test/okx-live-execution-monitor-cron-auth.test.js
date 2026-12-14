import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionMonitorCronAuthHandler } from "../src/okx-live-execution-monitor-cron-auth.js";

const token = "m".repeat(48);
const env = {
  OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: token,
  OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED: "true",
  OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1"
};
const request = (authorization = `Bearer ${token}`, method = "POST") =>
  new Request("https://preview.invalid/api/internal/live/execution/reconcile/cron", {
    method,
    headers: { authorization }
  });

test("Live monitor Cron rejects methods other than POST before invoking the runner", async () => {
  let calls = 0;
  const handler = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async () => { calls += 1; return validResult(); }
  });
  const response = await handler(request(`Bearer ${token}`, "GET"), env);
  assert.equal(response.status, 405);
  assert.equal(calls, 0);
});

test("Live monitor Cron hides the route for missing, malformed, or invalid bearer tokens", async () => {
  let calls = 0;
  const handler = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async () => { calls += 1; return validResult(); }
  });
  for (const authorization of ["", `Bearer ${"x".repeat(48)}`, `Basic ${token}`]) {
    const response = await handler(request(authorization), env);
    assert.equal(response.status, 404);
  }
  assert.equal(calls, 0);
});

test("Live monitor Cron fails closed unless enabled for the exact Preview scope", async () => {
  let calls = 0;
  const handler = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async () => { calls += 1; return validResult(); }
  });
  assert.equal((await handler(request(), { ...env, OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED: "false" })).status, 503);
  assert.equal((await handler(request(), { ...env, OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-live-v1" })).status, 503);
  assert.equal((await handler(request(), { ...env, OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: "short" })).status, 404);
  assert.equal(calls, 0);
});

test("Live monitor Cron returns only bounded read-only reconciliation metadata", async () => {
  let calls = 0;
  const handler = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async receivedEnv => {
      calls += 1;
      assert.equal(receivedEnv, env);
      return { ...validResult(), accountPayload: { private: true }, equityUsdt: 999 };
    }
  });
  const response = await handler(request(), env);
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
  assert.deepEqual(await response.json(), {
    status: "RECONCILED",
    mode: "live",
    readOnly: true,
    exchangeOrderWrites: false,
    checked: 3,
    attentionRequired: false
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("Live monitor Cron fails closed on runner errors and invalid result claims", async () => {
  const failed = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async () => { throw new Error("sensitive upstream details"); }
  });
  const invalid = createOkxLiveExecutionMonitorCronAuthHandler({
    runCron: async () => ({ status: "RECONCILED", mode: "live", readOnly: true, exchangeOrderWrites: true, checked: 1 })
  });
  const failedResponse = await failed(request(), env);
  const invalidResponse = await invalid(request(), env);
  assert.equal(failedResponse.status, 503);
  assert.deepEqual(await failedResponse.json(), {
    status: "FAILED", mode: "live", readOnly: true,
    exchangeOrderWrites: false, error: "LIVE_EXECUTION_MONITOR_CRON_FAILED"
  });
  assert.equal(invalidResponse.status, 503);
  assert.deepEqual(await invalidResponse.json(), {
    status: "FAILED", mode: "live", readOnly: true,
    exchangeOrderWrites: false, error: "LIVE_EXECUTION_MONITOR_RESULT_INVALID"
  });
});

function validResult() {
  return {
    status: "RECONCILED",
    mode: "live",
    readOnly: true,
    exchangeOrderWrites: false,
    checked: 3
  };
}
