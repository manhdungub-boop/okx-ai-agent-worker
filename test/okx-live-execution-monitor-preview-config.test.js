import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function parseJsonc(path) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8")
    .replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(source);
}

const config = parseJsonc("../wrangler.live-execution-monitor-preview.jsonc");
const sharedPreviewConfig = parseJsonc("../wrangler.jsonc");
const previewEntrypoint = readFileSync(new URL("../src/okx-live-execution-monitor-preview.js", import.meta.url), "utf8");
const sharedPreviewDeployConfig = parseJsonc("../wrangler.live-reviewer-shared-preview.jsonc");

test("Live Monitor Preview binds to the shared Preview Worker's reviewer ledger", () => {
  assert.equal(config.name, "okx-ai-agent-live-monitor-sandbox");
  assert.equal(config.main, "src/okx-live-execution-monitor-preview.js");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, true);
  assert.equal(config.previews.durable_objects, undefined);
  assert.equal(config.durable_objects.bindings[0].name, "OKX_LIVE_REVIEWER_LEDGER");
  assert.equal(config.durable_objects.bindings[0].class_name, "OkxLiveReviewerLedger");
  assert.equal(config.durable_objects.bindings[0].script_name, "okx-ai-agent-preview");
  assert.equal(config.exports, undefined);
  assert.equal(sharedPreviewConfig.exports.OkxLiveReviewerLedger.storage, "sqlite");
  assert.doesNotMatch(previewEntrypoint, /export\s*\{\s*OkxLiveReviewerLedger/);
  assert.equal(config.vars.OKX_LIVE_REVIEWER_SCOPE_ID, "okx-live-reviewer-preview-v1");
  assert.equal(config.previews.vars.OKX_LIVE_REVIEWER_SCOPE_ID, "okx-live-reviewer-preview-v1");
});

test("Shared Preview preserves existing Demo backtest and Live accounting refresh", () => {
  assert.equal(sharedPreviewConfig.previews.vars.OKX_DEMO_BACKTEST_JOBS_ENABLED, "true");
  assert.equal(sharedPreviewConfig.previews.vars.OKX_LIVE_ACCOUNTING_CRON_ENABLED, "true");
  assert.equal(sharedPreviewConfig.previews.vars.OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED, "false");
});

test("Live Monitor Preview cannot run Cron or execute the approved risk policy", () => {
  assert.equal(config.previews.vars.OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED, "false");
  const policy = JSON.parse(config.previews.vars.OKX_LIVE_RISK_POLICY_JSON);
  assert.equal(policy.enabled, false);
  assert.equal(policy.notForExecution, true);
  assert.equal(policy.policy.maxConcurrentPositions, 1);
  assert.equal(policy.policy.maxLossPerTradeUsdt, 0.25);
});

test("actual Preview entrypoint dispatches authenticated read-only diagnostics", () => {
  assert.match(previewEntrypoint, /createOkxLiveExecutionMonitorDiagnosticsHandler/);
  assert.match(previewEntrypoint, /handleDiagnostics/);
  assert.match(previewEntrypoint, /api\/internal\/live\/execution\/diagnostics/);
});

test("shared Preview deploy config reuses only the three existing stable DO namespaces", () => {
  assert.equal(sharedPreviewDeployConfig.name, "okx-ai-agent-preview");
  assert.equal(sharedPreviewDeployConfig.main, "src/okx-demo-worker-cloudflare.js");
  assert.equal(sharedPreviewDeployConfig.keep_vars, true);
  assert.equal(sharedPreviewDeployConfig.previews, undefined);
  assert.deepEqual(
    Object.keys(sharedPreviewDeployConfig.exports).sort(),
    ["OkxDemoExecutionLedger", "OkxDemoSnapshotLedger", "OkxLiveReviewerLedger"].sort()
  );
  assert.deepEqual(
    sharedPreviewDeployConfig.durable_objects.bindings.map(binding => binding.class_name).sort(),
    ["OkxDemoExecutionLedger", "OkxDemoSnapshotLedger", "OkxLiveReviewerLedger"].sort()
  );
  assert.equal(sharedPreviewDeployConfig.vars.OKX_LIVE_ACCOUNTING_CRON_ENABLED, "false");
  assert.equal(sharedPreviewDeployConfig.vars.OKX_LIVE_EXECUTION_SCOPE_ID, "okx-live-execution-preview-v1");
  assert.equal(sharedPreviewDeployConfig.vars.OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED, "false");
  const policy = JSON.parse(sharedPreviewDeployConfig.vars.OKX_LIVE_RISK_POLICY_JSON);
  assert.equal(policy.enabled, false);
  assert.equal(policy.notForExecution, true);
});
