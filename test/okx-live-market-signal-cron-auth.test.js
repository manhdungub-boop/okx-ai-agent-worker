import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveMarketSignalCronAuthHandler } from "../src/okx-live-market-signal-cron-auth.js";

const token = "s".repeat(48);
const env = {
  OKX_LIVE_SIGNAL_CRON_TOKEN: token,
  OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED: "true",
  OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1"
};
const request = (method = "POST", authorization = "Bearer " + token) =>
  new Request("https://preview.internal.invalid/api/internal/live/market/signals/cron", {
    method, headers: { authorization }
  });
const scanResult = {
  mode: "live", source: "OKX_PUBLIC_READ_ONLY_MARKET_SCANNER",
  readOnly: true, authenticated: false, ordersSubmitted: false,
  executionEnabled: false, scannedAt: 1800000000000, results: []
};

test("private signal Cron route accepts only the matching token and returns a read-only scan", async () => {
  let calls = 0;
  const handler = createOkxLiveMarketSignalCronAuthHandler({ scan: async () => { calls++; return scanResult; } });
  const response = await handler(request(), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), scanResult);
  assert.equal(calls, 1);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("private signal Cron route rejects wrong method and credentials before scanning", async () => {
  let calls = 0;
  const handler = createOkxLiveMarketSignalCronAuthHandler({ scan: async () => { calls++; return scanResult; } });
  assert.equal((await handler(request("GET"), env)).status, 405);
  assert.equal((await handler(request("POST", "Bearer wrong"), env)).status, 404);
  assert.equal(calls, 0);
});

test("private signal Cron route requires its Preview flag and exact execution scope", async () => {
  const handler = createOkxLiveMarketSignalCronAuthHandler({ scan: async () => scanResult });
  assert.equal((await handler(request(), { ...env, OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED: "false" })).status, 503);
  assert.equal((await handler(request(), { ...env, OKX_LIVE_EXECUTION_SCOPE_ID: "production" })).status, 503);
});

test("private signal Cron route rejects any scan result that is not explicitly read-only", async () => {
  const handler = createOkxLiveMarketSignalCronAuthHandler({
    scan: async () => ({ ...scanResult, executionEnabled: true })
  });
  assert.equal((await handler(request(), env)).status, 503);
});
