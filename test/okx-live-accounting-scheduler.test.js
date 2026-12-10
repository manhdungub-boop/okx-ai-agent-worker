import test from "node:test";
import assert from "node:assert/strict";
import { runOkxLiveAccountingCronWorker } from "../src/okx-live-accounting-scheduler.js";

const url = "https://preview-live-execution-runtime-v1-20261210-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron";
const env = { PREVIEW_URL: url, CRON_TOKEN: "t".repeat(64) };
const good = () => new Response(JSON.stringify({ status: "OK", mode: "live", readOnly: true, exchangeOrderWrites: false, completedPnlStreams: 4 }), { status: 200, headers: { "content-type": "application/json" } });

test("scheduler rejects missing, weak, or redirected Preview configuration before fetch", async () => {
  let calls = 0; const fetchImpl = async () => { calls++; return good(); };
  await assert.rejects(runOkxLiveAccountingCronWorker({ ...env, CRON_TOKEN: "short" }, fetchImpl), /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/);
  await assert.rejects(runOkxLiveAccountingCronWorker({ ...env, PREVIEW_URL: "https://other.invalid" }, fetchImpl), /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/);
  await assert.rejects(runOkxLiveAccountingCronWorker({ ...env, CRON_TOKEN: undefined }, fetchImpl), /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/);
  assert.equal(calls, 0);
});

test("scheduler sends only a token-authenticated POST to the pinned Preview accounting route", async () => {
  let captured;
  const result = await runOkxLiveAccountingCronWorker(env, async (target, options) => { captured = { target, options }; return good(); });
  assert.deepEqual(result, { status: "OK", completedPnlStreams: 4 });
  assert.equal(captured.target, url); assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers.authorization, `Bearer ${env.CRON_TOKEN}`);
  assert.equal(captured.options.body, "{}"); assert.equal(captured.options.redirect, "error");
});

test("scheduler rejects HTTP errors and incomplete PnL streams", async () => {
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async () => new Response("{}", { status: 503 })), /LIVE_ACCOUNTING_CRON_UNHEALTHY/);
  const incomplete = new Response(JSON.stringify({ status: "INCOMPLETE", mode: "live", readOnly: true, exchangeOrderWrites: false, completedPnlStreams: 3 }), { status: 200 });
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async () => incomplete), /LIVE_ACCOUNTING_CRON_UNHEALTHY/);
});

test("scheduler rejects any response that does not explicitly attest read-only/no-write mode", async () => {
  const unsafe = new Response(JSON.stringify({ status: "OK", mode: "live", readOnly: false, exchangeOrderWrites: true, completedPnlStreams: 4 }), { status: 200 });
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async () => unsafe), /LIVE_ACCOUNTING_CRON_UNHEALTHY/);
});
