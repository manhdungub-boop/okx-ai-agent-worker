import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionMonitorRpcPingHandler } from "../src/okx-live-execution-monitor-rpc-ping.js";

const token = "s".repeat(48);
const env = {
  OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: token,
  OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
  OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED: "false"
};

test("authenticated GET ping verifies the Preview RPC without enabling Cron", async () => {
  const calls = [];
  const handler = createOkxLiveExecutionMonitorRpcPingHandler({
    getLedgerStub: (receivedEnv, context) => {
      assert.equal(receivedEnv, env);
      assert.equal(context.marker, "preview");
      return {
        async verifyExecutionMonitorRpc(input) {
          calls.push(input);
          return {
            status: "OK",
            mode: "live",
            scopeId: env.OKX_LIVE_EXECUTION_SCOPE_ID,
            readOnly: true,
            exchangeOrderWrites: false
          };
        }
      };
    }
  });
  const response = await handler(new Request("https://preview.example.test/api/internal/live/execution/rpc/ping", {
    headers: { authorization: "Bearer " + token }
  }), env, { marker: "preview" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "OK",
    rpc: "connected",
    mode: "live",
    scopeId: "okx-live-execution-preview-v1",
    readOnly: true,
    exchangeOrderWrites: false
  });
  assert.deepEqual(calls, [{ internalRpcSecret: token }]);
  assert.equal(env.OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED, "false");
});

test("RPC ping hides the endpoint from unauthenticated callers", async () => {
  let called = false;
  const handler = createOkxLiveExecutionMonitorRpcPingHandler({
    getLedgerStub: () => { called = true; throw new Error("must not run"); }
  });
  const response = await handler(new Request("https://preview.example.test/api/internal/live/execution/rpc/ping"), env, {});
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
  assert.equal(called, false);
});

test("RPC ping is GET-only and fails closed when the Durable Object RPC is missing", async () => {
  const handler = createOkxLiveExecutionMonitorRpcPingHandler({ getLedgerStub: () => ({}) });
  const post = await handler(new Request("https://preview.example.test/api/internal/live/execution/rpc/ping", {
    method: "POST",
    headers: { authorization: "Bearer " + token }
  }), env, {});
  assert.equal(post.status, 405);
  const missing = await handler(new Request("https://preview.example.test/api/internal/live/execution/rpc/ping", {
    headers: { authorization: "Bearer " + token }
  }), env, {});
  assert.equal(missing.status, 503);
  assert.deepEqual(await missing.json(), { error: "LIVE_EXECUTION_MONITOR_RPC_UNAVAILABLE" });
});
