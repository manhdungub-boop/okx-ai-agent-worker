import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import schedulerWorker, { runOkxLiveAccountingCronWorker } from "../src/okx-live-accounting-scheduler.js";

const token = "t".repeat(64);
const now = 1800000000000;
const internalUrl = "https://okx-ai-agent-preview.internal/api/internal/live/accounting/cron";
const goodPayload = {
  status: "OK",
  mode: "live",
  readOnly: true,
  exchangeOrderWrites: false,
  completedPnlStreams: 4,
  equitySnapshotRecorded: true,
  equitySnapshotDuplicate: false,
  latestEquitySnapshotAt: now
};
const good = () => new Response(JSON.stringify(goodPayload), {
  status: 200,
  headers: { "content-type": "application/json" }
});
const envWith = fetch => {
  let probeSeen = false;
  return {
    CRON_TOKEN: token,
    LIVE_ACCOUNTING_PREVIEW: {
      fetch: async request => {
        if (!probeSeen) {
          probeSeen = true;
          assert.equal(request.url, "https://okx-ai-agent-preview.internal/api/internal/live/accounting/auth-probe");
          assert.equal(request.method, "POST");
          assert.equal(request.headers.get("authorization"), "Bearer " + token);
          assert.equal(request.redirect, "manual");
          return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
        }
        return fetch(request);
      }
    }
  };
};

test("scheduler fails closed without the private service binding or a strong token", async () => {
  let calls = 0;
  const fetch = async () => { calls++; return good(); };
  await assert.rejects(
    runOkxLiveAccountingCronWorker({ CRON_TOKEN: token }, () => now),
    /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/
  );
  const directEnv = { CRON_TOKEN: token, LIVE_ACCOUNTING_PREVIEW: { fetch } };
  await assert.rejects(
    runOkxLiveAccountingCronWorker(directEnv, () => now, 0),
    /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/
  );
  await assert.rejects(
    runOkxLiveAccountingCronWorker({ ...directEnv, CRON_TOKEN: "short" }, () => now),
    /LIVE_ACCOUNTING_CRON_CONFIG_INVALID/
  );
  assert.equal(calls, 0);
});

test("scheduler stops before accounting when the side-effect-free token probe fails", async () => {
  let calls = 0;
  const env = {
    CRON_TOKEN: token,
    LIVE_ACCOUNTING_PREVIEW: {
      fetch: async request => {
        calls++;
        assert.equal(request.url, "https://okx-ai-agent-preview.internal/api/internal/live/accounting/auth-probe");
        return new Response(null, { status: 404 });
      }
    }
  };
  await assert.rejects(
    runOkxLiveAccountingCronWorker(env, () => now),
    /LIVE_ACCOUNTING_CRON_AUTH_PROBE_FAILED/
  );
  assert.equal(calls, 1);
});

test("scheduler sends only a token-authenticated POST through the private Preview service binding", async () => {
  let captured;
  const result = await runOkxLiveAccountingCronWorker(envWith(async request => {
    captured = request;
    return good();
  }), () => now);

  assert.deepEqual(result, {
    status: "OK",
    completedPnlStreams: 4,
    equitySnapshotRecorded: true,
    equitySnapshotDuplicate: false,
    latestEquitySnapshotAt: now,
    equitySnapshotAgeMs: 0
  });
  assert.equal(captured.url, internalUrl);
  assert.equal(captured.method, "POST");
  assert.equal(captured.headers.get("authorization"), "Bearer " + token);
  assert.equal(captured.headers.get("content-type"), "application/json");
  assert.equal(await captured.text(), "{}");
  assert.equal(captured.redirect, "manual");
});

test("scheduler never follows redirects or forwards its bearer token to another host", async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    let calls = 0;
    await assert.rejects(
      runOkxLiveAccountingCronWorker(envWith(async request => {
        calls++;
        assert.equal(request.url, internalUrl);
        assert.equal(request.redirect, "manual");
        return new Response(null, {
          status,
          headers: { location: "https://attacker.example/collect" }
        });
      }), () => now),
      /LIVE_ACCOUNTING_CRON_REDIRECT_REJECTED/
    );
    assert.equal(calls, 1);
  }
});

test("scheduler rejects malformed JSON, HTTP errors and incomplete PnL streams", async () => {
  await assert.rejects(
    runOkxLiveAccountingCronWorker(envWith(async () => new Response("not-json", { status: 200 })), () => now),
    /LIVE_ACCOUNTING_CRON_RESPONSE_INVALID/
  );
  await assert.rejects(
    runOkxLiveAccountingCronWorker(envWith(async () => new Response("{}", { status: 503 })), () => now),
    /LIVE_ACCOUNTING_CRON_UNHEALTHY/
  );
  await assert.rejects(
    runOkxLiveAccountingCronWorker(envWith(async () => new Response(JSON.stringify({
      ...goodPayload,
      status: "INCOMPLETE",
      completedPnlStreams: 3
    }), { status: 200 })), () => now),
    /LIVE_ACCOUNTING_CRON_UNHEALTHY/
  );
});

test("scheduler rejects any response that does not explicitly attest read-only/no-write mode", async () => {
  await assert.rejects(
    runOkxLiveAccountingCronWorker(envWith(async () => new Response(JSON.stringify({
      ...goodPayload,
      readOnly: false,
      exchangeOrderWrites: true
    }), { status: 200 })), () => now),
    /LIVE_ACCOUNTING_CRON_UNHEALTHY/
  );
});

test("scheduler rejects missing, stale, future, or unconfirmed equity snapshots", async () => {
  const response = value => new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
  await assert.rejects(
    runOkxLiveAccountingCronWorker(envWith(async () => response({
      ...goodPayload, latestEquitySnapshotAt: null
    })), () => now),
    /LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE/
  );
  await assert.rejects(
    runOkxLiveAccountingCronWorker(envWith(async () => response({
      ...goodPayload, latestEquitySnapshotAt: now - 60001
    })), () => now),
    /LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE/
  );
  await assert.rejects(
    runOkxLiveAccountingCronWorker(envWith(async () => response({
      ...goodPayload, latestEquitySnapshotAt: now + 1
    })), () => now),
    /LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE/
  );
  await assert.rejects(
    runOkxLiveAccountingCronWorker(envWith(async () => response({
      ...goodPayload,
      equitySnapshotRecorded: false,
      equitySnapshotDuplicate: false
    })), () => now),
    /LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE/
  );
  const duplicate = await runOkxLiveAccountingCronWorker(envWith(async () => response({
    ...goodPayload,
    equitySnapshotRecorded: false,
    equitySnapshotDuplicate: true
  })), () => now);
  assert.equal(duplicate.equitySnapshotDuplicate, true);
});

test("scheduled handler logs only a sanitized HTTP failure code and status", async () => {
  const messages = [];
  const originalError = console.error;
  console.error = (...args) => messages.push(args);
  try {
    await assert.rejects(
      schedulerWorker.scheduled({}, envWith(async () => new Response(
        JSON.stringify({ status: "NOT_FOUND" }),
        { status: 404, headers: { "content-type": "application/json" } }
      ))),
      /LIVE_ACCOUNTING_CRON_UNHEALTHY/
    );
  } finally {
    console.error = originalError;
  }
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], "LIVE_ACCOUNTING_CRON_FAILED");
  assert.deepEqual(messages[0][1], {
    code: "LIVE_ACCOUNTING_CRON_UNHEALTHY",
    upstreamStatus: 404,
    upstreamContentType: "application/json"
  });
  assert.equal(JSON.stringify(messages).includes(token), false);
  assert.equal(JSON.stringify(messages).includes("NOT_FOUND"), false);
});

test("scheduled handler sanitizes service binding transport failures", async () => {
  const messages = [];
  const originalError = console.error;
  console.error = (...args) => messages.push(args);
  try {
    await assert.rejects(
      schedulerWorker.scheduled({}, envWith(async () => {
        throw new Error("sensitive transport details");
      })),
      /LIVE_ACCOUNTING_CRON_SERVICE_FETCH_FAILED/
    );
  } finally {
    console.error = originalError;
  }
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0], [
    "LIVE_ACCOUNTING_CRON_FAILED",
    { code: "LIVE_ACCOUNTING_CRON_SERVICE_FETCH_FAILED" }
  ]);
  assert.equal(JSON.stringify(messages).includes(token), false);
  assert.equal(JSON.stringify(messages).includes("sensitive transport details"), false);
});

test("dedicated scheduler cadence remains inside the Live ledger five-minute PnL freshness limit", async () => {
  const rawConfig = await readFile(
    new URL("../wrangler.live-accounting-scheduler.jsonc", import.meta.url),
    "utf8"
  );
  const config = JSON.parse(rawConfig);
  assert.deepEqual(config.triggers?.crons, ["*/2 * * * *"]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.services, [{
    binding: "LIVE_ACCOUNTING_PREVIEW",
    service: "okx-ai-agent-preview"
  }]);
  assert.equal(config.vars?.PREVIEW_URL, undefined);
  assert.ok(2 * 60 * 1000 < 5 * 60 * 1000);
});
