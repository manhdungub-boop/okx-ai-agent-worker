import test from "node:test";
import assert from "node:assert/strict";
import { runOkxLiveExecutionMonitorScheduler } from "../src/okx-live-execution-monitor-scheduler.js";

const env = {
  PREVIEW_URL: "https://085f5871-okx-ai-agent-live-monitor-sandbox.okx-ai-agent-preview.workers.dev/api/internal/live/execution/reconcile/cron",
  CRON_TOKEN: "x".repeat(48)
};

test("scheduler forwards one authenticated POST and accepts read-only success", async () => {
  let calls = 0;
  const result = await runOkxLiveExecutionMonitorScheduler(env, async (url, init) => {
    calls += 1;
    assert.equal(url, env.PREVIEW_URL);
    assert.equal(init.method, "POST");
    assert.equal(init.headers.authorization, "Bearer " + env.CRON_TOKEN);
    assert.equal(init.redirect, "manual");
    return new Response(JSON.stringify({
      status: "NOT_DUE", mode: "live", readOnly: true,
      exchangeOrderWrites: false, checked: 0, attentionRequired: false
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { status: "NOT_DUE", checked: 0, readOnly: true, exchangeOrderWrites: false });
});

test("scheduler accepts a feature-branch Preview hostname without relaxing endpoint scope", async () => {
  const featurePreviewUrl = "https://fix-final-integrated-live-rea-okx-ai-agent-live-monitor-sandbox.okx-ai-agent-preview.workers.dev/api/internal/live/execution/reconcile/cron";
  let calledUrl = "";
  const result = await runOkxLiveExecutionMonitorScheduler({
    ...env, PREVIEW_URL: featurePreviewUrl
  }, async (url) => {
    calledUrl = url;
    return new Response(JSON.stringify({
      status: "NOT_DUE", mode: "live", readOnly: true,
      exchangeOrderWrites: false, checked: 0, attentionRequired: false
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.equal(calledUrl, featurePreviewUrl);
  assert.equal(result.status, "NOT_DUE");
});

test("scheduler rejects non-Preview URLs, redirects and unhealthy responses", async () => {
  await assert.rejects(runOkxLiveExecutionMonitorScheduler({
    ...env, PREVIEW_URL: "https://example.com/api/internal/live/execution/reconcile/cron"
  }), /LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID/);
  await assert.rejects(runOkxLiveExecutionMonitorScheduler({
    ...env, PREVIEW_URL: "https://feat-live-readonly-reconciliation-cron-v1-20261214-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/execution/reconcile/cron"
  }), /LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID/);
  await assert.rejects(runOkxLiveExecutionMonitorScheduler({
    ...env, PREVIEW_URL: "https://feat-live-readonly-reconciliation-cron-v1-20261214-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron"
  }), /LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID/);
  await assert.rejects(runOkxLiveExecutionMonitorScheduler(env, async () =>
    new Response("", { status: 302, headers: { location: "https://example.com/" } })
  ), /LIVE_EXECUTION_MONITOR_SCHEDULER_REDIRECT_REJECTED/);
  await assert.rejects(runOkxLiveExecutionMonitorScheduler(env, async () =>
    new Response(JSON.stringify({
      status: "ATTENTION_REQUIRED", mode: "live", readOnly: true,
      exchangeOrderWrites: false, checked: 1, attentionRequired: true
    }), { status: 503 })
  ), /LIVE_EXECUTION_MONITOR_SCHEDULER_UNHEALTHY/);
});
