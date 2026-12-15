import test from "node:test";
import assert from "node:assert/strict";
import { runOkxLiveExecutionMonitorScheduler } from "../src/okx-live-execution-monitor-scheduler.js";

const token = "x".repeat(48);
const healthy = (status = "NOT_DUE") => new Response(JSON.stringify({
  status,
  mode: "live",
  readOnly: true,
  exchangeOrderWrites: false,
  checked: 0,
  attentionRequired: false
}), { status: 200, headers: { "content-type": "application/json" } });

test("scheduler forwards one authenticated POST through the private service binding", async () => {
  let calls = 0;
  const env = {
    CRON_TOKEN: token,
    LIVE_MONITOR_SANDBOX: {
      async fetch(request) {
        calls += 1;
        assert.equal(request.method, "POST");
        assert.equal(new URL(request.url).hostname, "okx-live-monitor-sandbox.internal");
        assert.equal(new URL(request.url).pathname, "/api/internal/live/execution/reconcile/cron");
        assert.equal(request.headers.get("authorization"), `Bearer ${token}`);
        assert.equal(request.headers.get("content-type"), "application/json");
        assert.equal(await request.text(), "{}");
        assert.equal(request.redirect, "manual");
        return healthy();
      }
    }
  };
  const result = await runOkxLiveExecutionMonitorScheduler(env);
  assert.equal(calls, 1);
  assert.deepEqual(result, {
    status: "NOT_DUE", checked: 0, readOnly: true, exchangeOrderWrites: false
  });
});

test("scheduler fails closed without the private service binding", async () => {
  await assert.rejects(
    runOkxLiveExecutionMonitorScheduler({ CRON_TOKEN: token, PREVIEW_URL: "https://example.com" }),
    /LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID/
  );
});

test("scheduler rejects redirects from the private service binding", async () => {
  const env = {
    CRON_TOKEN: token,
    LIVE_MONITOR_SANDBOX: { async fetch() { return new Response(null, { status: 302, headers: { location: "https://example.com" } }); } }
  };
  await assert.rejects(runOkxLiveExecutionMonitorScheduler(env), /LIVE_EXECUTION_MONITOR_SCHEDULER_REDIRECT_REJECTED/);
});

test("scheduler rejects responses that do not prove Live read-only invariants", async () => {
  const env = {
    CRON_TOKEN: token,
    LIVE_MONITOR_SANDBOX: { async fetch() { return new Response(JSON.stringify({ status: "RECONCILED", mode: "live", readOnly: true, exchangeOrderWrites: true, checked: 1, attentionRequired: false }), { status: 200 }); } }
  };
  await assert.rejects(runOkxLiveExecutionMonitorScheduler(env), /LIVE_EXECUTION_MONITOR_SCHEDULER_UNHEALTHY/);
});

test("scheduler rejects attention-required reconciliation from the sandbox", async () => {
  const env = {
    CRON_TOKEN: token,
    LIVE_MONITOR_SANDBOX: {
      async fetch() {
        return new Response(JSON.stringify({
          status: "ATTENTION_REQUIRED",
          mode: "live",
          readOnly: true,
          exchangeOrderWrites: false,
          checked: 1,
          attentionRequired: true
        }), { status: 503, headers: { "content-type": "application/json" } });
      }
    }
  };
  await assert.rejects(
    runOkxLiveExecutionMonitorScheduler(env),
    /LIVE_EXECUTION_MONITOR_SCHEDULER_UNHEALTHY/
  );
});

test("scheduler rejects malformed JSON from the private service binding", async () => {
  const env = {
    CRON_TOKEN: token,
    LIVE_MONITOR_SANDBOX: { async fetch() { return new Response("not-json", { status: 200 }); } }
  };
  await assert.rejects(runOkxLiveExecutionMonitorScheduler(env), /LIVE_EXECUTION_MONITOR_SCHEDULER_RESPONSE_INVALID/);
});
