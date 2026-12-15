import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const config = JSON.parse(
  readFileSync(new URL("../wrangler.live-execution-monitor-preview.jsonc", import.meta.url), "utf8")
);

test("Live Monitor Preview uses its own Reviewer Ledger binding", () => {
  assert.equal(config.name, "okx-ai-agent-live-monitor-sandbox");
  assert.equal(config.main, "src/okx-live-execution-monitor-preview.js");
  const binding = config.previews.durable_objects.bindings[0];
  assert.equal(binding.name, "OKX_LIVE_REVIEWER_LEDGER");
  assert.equal(binding.class_name, "OkxLiveReviewerLedger");
  assert.equal(binding.script_name, undefined, "Preview DO must not bind to the base Worker namespace");
  assert.equal(config.exports.OkxLiveReviewerLedger.storage, "sqlite");

});

test("Live Monitor Preview cannot run Cron or execute the approved risk policy", () => {
  assert.equal(config.previews.vars.OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED, "false");
  const policy = JSON.parse(config.previews.vars.OKX_LIVE_RISK_POLICY_JSON);
  assert.equal(policy.enabled, false);
  assert.equal(policy.notForExecution, true);
  assert.equal(policy.policy.maxConcurrentPositions, 1);
  assert.equal(policy.policy.maxLossPerTradeUsdt, 0.25);
});
