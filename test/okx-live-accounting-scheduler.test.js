import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runOkxLiveAccountingCronWorker } from "../src/okx-live-accounting-scheduler.js";

const url = "https://01456faf-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron";
const env = { PREVIEW_URL: url, CRON_TOKEN: "t".repeat(64) };
const now = 1800000000000;
const schedulerConfig = JSON.parse(await readFile(new URL("../wrangler.live-accounting-scheduler.jsonc", import.meta.url), "utf8"));

test("scheduler config retains the currently verified branch Preview accounting host", () => {
  assert.equal(schedulerConfig.vars.PREVIEW_URL, "https://preview-live-execution-runtime-v1-20261210-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron");
});
const good = () => new Response(JSON.stringify({ status: "OK", mode: "live", readOnly: true, exchangeOrderWrites: false, completedPnlStreams: 4, equitySnapshotRecorded: true, equitySnapshotDuplicate: false, latestEquitySnapshotAt: now }), { status: 200, headers: { "content-type": "application/json" } });

test("scheduler accepts the canonical dedicated OKX Preview Worker hostname", async () => {
  const directUrl = "https://okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron";
  const result = await runOkxLiveAccountingCronWorker({ ...env, PREVIEW_URL: directUrl }, async (target, options) => {
    assert.equal(target, directUrl);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "manual");
    return good();
  }, () => now);
  assert.equal(result.status, "OK");
});

test("scheduler rejects missing, weak, or redirected Preview configuration before fetch", async () => {
  let calls = 0; const fetchImpl = async () => { calls++; return good(); };
  await assert.rejects(runOkxLiveAccountingCronWorker({ ...env, CRON_TOKEN: "short" }, fetchImpl, () => now), /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/);
  for (const invalidUrl of [
    "https://other.invalid/api/internal/live/accounting/cron",
    "http://01456faf-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron",
    "https://01456faf-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/other",
    "https://user:pass@01456faf-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron",
    "https://01456faf-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron?redirect=https://other.invalid",
    "https://01456faf-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev:8443/api/internal/live/accounting/cron",
    "https://preview-untrusted.example.workers.dev/api/internal/live/accounting/cron"
  ]) {
    await assert.rejects(runOkxLiveAccountingCronWorker({ ...env, PREVIEW_URL: invalidUrl }, fetchImpl, () => now), /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/);
  }
  await assert.rejects(runOkxLiveAccountingCronWorker({ ...env, CRON_TOKEN: undefined }, fetchImpl, () => now), /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/);
  assert.equal(calls, 0);
});

test("scheduler sends only a token-authenticated POST to the configured isolated Preview accounting route", async () => {
  let captured;
  const result = await runOkxLiveAccountingCronWorker(env, async (target, options) => { captured = { target, options }; return good(); }, () => now);
  assert.deepEqual(result, { status: "OK", completedPnlStreams: 4, equitySnapshotRecorded: true, equitySnapshotDuplicate: false, latestEquitySnapshotAt: now, equitySnapshotAgeMs: 0 });
  assert.equal(captured.target, url); assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers.authorization, `Bearer ${env.CRON_TOKEN}`);
  assert.equal(captured.options.body, "{}"); assert.equal(captured.options.redirect, "manual");
});

test("scheduler never follows redirects or forwards its bearer token to another host", async () => {
  for (const status of [301,302,303,307,308]) {
    let calls=0;
    await assert.rejects(runOkxLiveAccountingCronWorker(env, async (target, options) => {
      calls++;
      assert.equal(target, url);
      assert.equal(options.redirect, "manual");
      return new Response(null, {status,headers:{location:"https://attacker.example/collect"}});
    }, () => now), /LIVE_ACCOUNTING_CRON_REDIRECT_REJECTED/);
    assert.equal(calls,1);
  }
});

test("scheduler rejects HTTP errors and incomplete PnL streams", async () => {
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async () => new Response("{}", { status: 503 }), () => now), /LIVE_ACCOUNTING_CRON_UNHEALTHY/);
  const incomplete = new Response(JSON.stringify({ status: "INCOMPLETE", mode: "live", readOnly: true, exchangeOrderWrites: false, completedPnlStreams: 3 }), { status: 200 });
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async () => incomplete, () => now), /LIVE_ACCOUNTING_CRON_UNHEALTHY/);
});

test("scheduler rejects any response that does not explicitly attest read-only/no-write mode", async () => {
  const unsafe = new Response(JSON.stringify({ status: "OK", mode: "live", readOnly: false, exchangeOrderWrites: true, completedPnlStreams: 4 }), { status: 200 });
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async () => unsafe, () => now), /LIVE_ACCOUNTING_CRON_UNHEALTHY/);
});


test("scheduler rejects missing, stale, future, or unconfirmed equity snapshots", async () => {
  const payload = { status:"OK", mode:"live", readOnly:true, exchangeOrderWrites:false,
    completedPnlStreams:4, equitySnapshotRecorded:true, equitySnapshotDuplicate:false,
    latestEquitySnapshotAt:now };
  const response = value => new Response(JSON.stringify(value), { status:200,
    headers:{"content-type":"application/json"} });
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async()=>response({ ...payload, latestEquitySnapshotAt:null }), ()=>now),
    /LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE/);
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async()=>response({ ...payload, latestEquitySnapshotAt:now-60001 }), ()=>now),
    /LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE/);
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async()=>response({ ...payload, latestEquitySnapshotAt:now+1 }), ()=>now),
    /LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE/);
  await assert.rejects(runOkxLiveAccountingCronWorker(env, async()=>response({ ...payload, equitySnapshotRecorded:false, equitySnapshotDuplicate:false }), ()=>now),
    /LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE/);
  const duplicate = await runOkxLiveAccountingCronWorker(env, async()=>response({ ...payload,
    equitySnapshotRecorded:false, equitySnapshotDuplicate:true }), ()=>now);
  assert.equal(duplicate.equitySnapshotDuplicate,true);
});
