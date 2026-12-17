import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveAccountingCronAuthHandler } from "../src/okx-live-accounting-cron-auth.js";
import { createOkxLiveAccountingAuthProbeHandler } from "../src/okx-live-accounting-auth-probe.js";
import { runOkxLiveAccountingCronWorker } from "../src/okx-live-accounting-scheduler.js";

const token = "a".repeat(48);
const env = {
  OKX_LIVE_ACCOUNTING_CRON_TOKEN: token,
  OKX_LIVE_ACCOUNTING_CRON_ENABLED: "true",
  OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1"
};
const request = (authorization = "Bearer " + token, method = "POST") =>
  new Request("https://preview.invalid/api/internal/live/accounting/cron", {
    method,
    headers: { authorization }
  });

test("internal accounting cron rejects methods other than POST", async () => {
  let calls = 0;
  const handler = createOkxLiveAccountingCronAuthHandler({
    runCron: async () => { calls++; return { status: "OK" }; }
  });
  const response = await handler(request("Bearer " + token, "GET"), env);
  assert.equal(response.status, 405);
  assert.equal(calls, 0);
});

test("internal accounting cron hides the route from missing and invalid bearer tokens", async () => {
  let calls = 0;
  const handler = createOkxLiveAccountingCronAuthHandler({
    runCron: async () => { calls++; return { status: "OK" }; }
  });
  for (const auth of ["", "Bearer wrong", "Basic " + token]) {
    const response = await handler(request(auth), env);
    assert.equal(response.status, 404);
  }
  assert.equal(calls, 0);
});

test("internal accounting cron fails closed unless the exact Preview scope and flag are enabled", async () => {
  let calls = 0;
  const handler = createOkxLiveAccountingCronAuthHandler({
    runCron: async () => { calls++; return { status: "OK" }; }
  });
  assert.equal((await handler(request(), {
    ...env,
    OKX_LIVE_ACCOUNTING_CRON_ENABLED: "false"
  })).status, 503);
  assert.equal((await handler(request(), {
    ...env,
    OKX_LIVE_EXECUTION_SCOPE_ID: "wrong-scope"
  })).status, 503);
  assert.equal((await handler(request(), {
    ...env,
    OKX_LIVE_ACCOUNTING_CRON_TOKEN: "short"
  })).status, 404);
  assert.equal(calls, 0);
});

test("internal accounting cron invokes only the supplied accounting runner and returns compact read-only metadata", async () => {
  const latestEquitySnapshotAt = 1796960000000;
  let calls = 0;
  const handler = createOkxLiveAccountingCronAuthHandler({
    runCron: async receivedEnv => {
      calls++;
      assert.equal(receivedEnv, env);
      return {
        status: "OK",
        completedPnlStreams: 4,
        equitySnapshotRecorded: true,
        equitySnapshotDuplicate: false,
        latestEquitySnapshotAt,
        equityUsdt: 999,
        accountPayload: { private: true }
      };
    }
  });
  const response = await handler(request(), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
  assert.deepEqual(body, {
    status: "OK",
    mode: "live",
    readOnly: true,
    exchangeOrderWrites: false,
    completedPnlStreams: 4,
    equitySnapshotRecorded: true,
    equitySnapshotDuplicate: false,
    latestEquitySnapshotAt
  });
  assert.equal("equityUsdt" in body, false);
  assert.equal("accountPayload" in body, false);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("internal accounting cron fails closed on incomplete history or runner errors", async () => {
  const incomplete = createOkxLiveAccountingCronAuthHandler({
    runCron: async () => ({
      status: "INCOMPLETE",
      completedPnlStreams: 3,
      diagnosticCode: "HISTORY_INCOMPLETE"
    })
  });
  const failed = createOkxLiveAccountingCronAuthHandler({
    runCron: async () => { throw new Error("NETWORK_FAIL"); }
  });
  const a = await incomplete(request(), env);
  const b = await failed(request(), env);
  assert.equal(a.status, 503);
  assert.equal((await a.json()).status, "INCOMPLETE");
  assert.equal(b.status, 503);
  assert.equal((await b.json()).error, "NETWORK_FAIL");
});

test("scheduler accepts the authenticated Cron wrapper's allowlisted fresh snapshot response", async () => {
  const now = 1800000000000;
  const latestEquitySnapshotAt = now - 250;
  const authHandler = createOkxLiveAccountingCronAuthHandler({
    runCron: async () => ({
      status: "OK",
      completedPnlStreams: 4,
      equitySnapshotRecorded: true,
      equitySnapshotDuplicate: false,
      latestEquitySnapshotAt,
      equityUsdt: 999,
      accountPayload: { private: true }
    })
  });
  const authProbeHandler = createOkxLiveAccountingAuthProbeHandler();
  const schedulerEnv = {
    CRON_TOKEN: token,
    LIVE_ACCOUNTING_PREVIEW: {
      fetch: async internalRequest => {
        const path = new URL(internalRequest.url).pathname;
        if (path === "/api/internal/live/accounting/auth-probe") {
          return authProbeHandler(internalRequest, env);
        }
        if (path === "/api/internal/live/accounting/cron") {
          return authHandler(internalRequest, env);
        }
        return new Response(null, { status: 404 });
      }
    }
  };
  const result = await runOkxLiveAccountingCronWorker(schedulerEnv, () => now);
  assert.deepEqual(result, {
    status: "OK",
    completedPnlStreams: 4,
    equitySnapshotRecorded: true,
    equitySnapshotDuplicate: false,
    latestEquitySnapshotAt,
    equitySnapshotAgeMs: 250
  });
});
