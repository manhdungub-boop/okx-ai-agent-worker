import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import signalScheduler, { runOkxLiveSignalCronWorker } from "../src/okx-live-signal-scheduler.js";
import { OkxLiveSignalDedupeCoordinator } from "../src/okx-live-signal-dedupe.js";

const token = "c".repeat(48);
const now = Date.now();
const claimId = "11111111-1111-4111-8111-111111111111";
const plan = {
  status: "SCENARIO_ONLY", side: "long", entryType: "limit_reference",
  executionEligible: false, marginMode: "isolated", leverageCap: 2,
  entryPrice: 100, stopLoss: 90, takeProfit: 115,
  contractSize: 0.01, notionalUsdt: 1,
  estimatedTotalRiskUsdt: 0.12, rewardRisk: 1.5
};
const item = {
  instrumentId: "BTC-USDT-SWAP", alert: "WATCH_LONG_SETUP",
  signal: { signal: "BULLISH_SETUP" },
  market: { marketDataAgeMs: 1000, marketDataTimestamp: now - 1000 },
  riskPlan: plan, execution: { eligible: false, ordersSubmitted: false }
};
const payload = {
  mode: "live", readOnly: true, authenticated: false,
  ordersSubmitted: false, executionEnabled: false,
  scannedAt: now, results: [item]
};

function createStorage() {
  const data = new Map();
  let tail = Promise.resolve();
  const storage = {
    async get(key) { return data.get(key); },
    async put(key, value) { data.set(key, value); },
    async delete(key) { data.delete(key); },
    transaction(callback) {
      const result = tail.then(() => callback(storage));
      tail = result.catch(() => {});
      return result;
    }
  };
  return { data, storage };
}

function envWith({ scanResponse, telegramResponse } = {}) {
  const sent = [];
  const { data, storage } = createStorage();
  const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
  const stub = { fetch: (input, init) => coordinator.fetch(input instanceof Request ? input : new Request(input, init)) };
  return {
    sent, data, coordinator,
    env: {
      OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED: "true",
      CRON_TOKEN: token,
      OKX_LIVE_SIGNAL_TELEGRAM_BOT_TOKEN: "telegram-secret",
      OKX_LIVE_SIGNAL_TELEGRAM_CHAT_ID: "123456",
      SIGNAL_DEDUPE_LOCK: {
        idFromName(name) {
          assert.equal(name, "okx-live-signal-dedupe-v1");
          return "stable-object-id";
        },
        get(id) {
          assert.equal(id, "stable-object-id");
          return stub;
        }
      },
      SIGNAL_PREVIEW: { async fetch(request) {
        assert.equal(request.method, "POST");
        assert.equal(request.url, "https://okx-ai-agent-preview.internal/api/internal/live/market/signals/cron");
        assert.equal(request.headers.get("authorization"), "Bearer " + token);
        return scanResponse ?? new Response(JSON.stringify(payload), {
          status: 200, headers: { "content-type": "application/json" }
        });
      } }
    },
    fetchImpl: async (url, init) => {
      sent.push({ url, init, body: JSON.parse(init.body) });
      return telegramResponse ?? new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
  };
}

test("signal scheduler is inert by default when disabled", async () => {
  const result = await runOkxLiveSignalCronWorker({ OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED: "false" });
  assert.deepEqual(result, { status: "DISABLED", alertsSent: 0, ordersSubmitted: false });
});

test("signal scheduler requires Telegram and atomic Durable Object configuration before scanning", async () => {
  const fixture = envWith();
  delete fixture.env.SIGNAL_DEDUPE_LOCK;
  await assert.rejects(() => runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_CRON_CONFIG_INVALID/);
});

test("signal scheduler sends one qualified read-only alert and atomically marks it sent", async () => {
  const fixture = envWith();
  const first = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  });
  const second = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  });
  assert.equal(first.alertsSent, 1);
  assert.equal(first.ordersSubmitted, false);
  assert.equal(second.alertsSent, 0);
  assert.equal(second.alertsSuppressed, 1);
  assert.equal(fixture.sent.length, 1);
  assert.equal(fixture.sent[0].body.chat_id, "123456");
  assert.match(fixture.sent[0].body.text, /KHÔNG tự đặt lệnh/);
  const record = [...fixture.data.values()][0];
  assert.equal(record.state, "sent");
});

test("Durable Object transaction allows exactly one winner across concurrent claims", async () => {
  const { data, storage } = createStorage();
  const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
  const key = "live-signal-v1:BTC-USDT-SWAP:WATCH_LONG_SETUP";
  const request = index => coordinator.fetch(new Request("https://dedupe.internal/claim", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "claim", key, claimId: "11111111-1111-4111-8111-" + String(index + 1).padStart(12, "0") })
  }));
  const results = await Promise.all(Array.from({ length: 20 }, (_, index) => request(index)));
  const bodies = await Promise.all(results.map(response => response.json()));
  assert.equal(bodies.filter(body => body.claimed === true).length, 1);
  assert.equal(bodies.filter(body => body.claimed === false).length, 19);
  assert.equal(data.get(key).state, "pending");
});


test("Durable Object permits a fresh claim after a conclusive rejection retry window expires", async () => {
  const key = "live-signal-v1:ETH-USDT-SWAP:WATCH_LONG_SETUP";
  for (const retryAt of [Date.now() + 60000, Date.now() - 1]) {
    const { data, storage } = createStorage();
    const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
    data.set(key, {
      state: "rejected", claimId, updatedAt: Date.now() - 120000, retryAt
    });
    const response = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "claim", key,
        claimId: "88888888-8888-4888-8888-888888888888"
      })
    }));
    const result = await response.json();
    assert.equal(result.claimed, retryAt < Date.now());
    if (result.claimed) assert.equal(data.get(key).state, "pending");
    else assert.equal(data.get(key).state, "rejected");
  }
});

test("Durable Object uses a rolling six-hour cooldown without epoch-bucket edge duplicates", async () => {
  const { data, storage } = createStorage();
  const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
  const key = "live-signal-v1:BTC-USDT-SWAP:WATCH_LONG_SETUP";
  data.set(key, { state: "sent", updatedAt: Date.now() - 6 * 60 * 60 * 1000 - 1 });
  const response = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "claim", key, claimId })
  }));
  const result = await response.json();
  assert.equal(result.claimed, true);
  assert.equal(data.get(key).state, "pending");
});

test("Durable Object refuses invalid keys and never releases sent or uncertain claims", async () => {
  const { data, storage } = createStorage();
  const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
  const invalid = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "claim", key: "production:BTC", claimId })
  }));
  assert.equal(invalid.status, 400);

  const key = "live-signal-v1:ETH-USDT-SWAP:WATCH_LONG_SETUP";
  for (const state of ["sent", "uncertain"]) {
    await coordinator.fetch(new Request("https://dedupe.internal/claim", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "claim", key, claimId })
    }));
    await coordinator.fetch(new Request("https://dedupe.internal/begin_send", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "begin_send", key, claimId, marketDataTimestamp: Date.now() })
    }));
    await coordinator.fetch(new Request("https://dedupe.internal/" + state, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: state, key, claimId })
    }));
    const released = await coordinator.fetch(new Request("https://dedupe.internal/release", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "release", key, claimId })
    }));
    assert.equal((await released.json()).released, false);
    assert.equal(data.get(key).state, state);
    const reclaim = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "claim", key, claimId: "44444444-4444-4444-8444-444444444444" })
    }));
    assert.equal((await reclaim.json()).claimed, false);
    await storage.delete(key);
  }
});


test("expired pending lease can be reclaimed, but the previous owner loses every transition", async () => {
  const { data, storage } = createStorage();
  const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
  const key = "live-signal-v1:BTC-USDT-SWAP:WATCH_LONG_SETUP";
  const oldId = claimId;
  const newId = "22222222-2222-4222-8222-222222222222";
  data.set(key, { state: "pending", claimId: oldId, createdAt: Date.now() - 120001, updatedAt: Date.now() - 120001 });

  const claimResponse = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "claim", key, claimId: newId })
  }));
  assert.deepEqual(await claimResponse.json(), { claimed: true, state: "pending", claimId: newId });

  const staleBegin = await coordinator.fetch(new Request("https://dedupe.internal/begin_send", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "begin_send", key, claimId: oldId, marketDataTimestamp: Date.now() })
  }));
  assert.equal((await staleBegin.json()).started, false);
  assert.equal(data.get(key).state, "pending");
  assert.equal(data.get(key).claimId, newId);

  const staleRelease = await coordinator.fetch(new Request("https://dedupe.internal/release", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "release", key, claimId: oldId })
  }));
  assert.equal((await staleRelease.json()).released, false);
  assert.equal(data.get(key).state, "pending");
  assert.equal(data.get(key).claimId, newId);

  const started = await coordinator.fetch(new Request("https://dedupe.internal/begin_send", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "begin_send", key, claimId: newId, marketDataTimestamp: Date.now() })
  }));
  assert.equal((await started.json()).started, true);
  assert.equal(data.get(key).state, "sending");
  assert.equal(data.get(key).claimId, newId);

  for (const [action, extra] of [
    ["sent", {}], ["uncertain", {}], ["rejected", { retryAfterSeconds: 0 }]
  ]) {
    const response = await coordinator.fetch(new Request("https://dedupe.internal/" + action, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, key, claimId: oldId, ...extra })
    }));
    assert.equal((await response.json()).updated, false);
    assert.equal(data.get(key).state, "sending");
    assert.equal(data.get(key).claimId, newId);
  }
});

test("fresh pending lease is not reclaimable and expired pending cannot begin sending", async () => {
  const { data, storage } = createStorage();
  const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
  const key = "live-signal-v1:ETH-USDT-SWAP:WATCH_LONG_SETUP";
  data.set(key, { state: "pending", claimId, createdAt: Date.now(), updatedAt: Date.now() });
  const blocked = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "claim", key, claimId: "33333333-3333-4333-8333-333333333333" })
  }));
  assert.equal((await blocked.json()).claimed, false);

  data.set(key, { state: "pending", claimId, createdAt: Date.now() - 120000, updatedAt: Date.now() - 120000 });
  const expired = await coordinator.fetch(new Request("https://dedupe.internal/begin_send", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "begin_send", key, claimId, marketDataTimestamp: Date.now() })
  }));
  assert.equal((await expired.json()).started, false);
  assert.equal(data.get(key).state, "pending");
});


test("Durable Object refuses begin_send when market data expired during the coordinator round trip", async () => {
  const { data, storage } = createStorage();
  const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
  const key = "live-signal-v1:BTC-USDT-SWAP:WATCH_LONG_SETUP";
  const currentClaimId = "55555555-5555-4555-8555-555555555555";
  const claim = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "claim", key, claimId: currentClaimId })
  }));
  assert.equal((await claim.json()).claimed, true);

  const expired = await coordinator.fetch(new Request("https://dedupe.internal/begin_send", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: "begin_send", key, claimId: currentClaimId,
      marketDataTimestamp: Date.now() - 30001
    })
  }));
  assert.equal((await expired.json()).started, false);
  assert.equal(data.get(key).state, "pending");
});

test("scheduler never calls Telegram when atomic begin_send is denied", async () => {
  const fixture = envWith();
  const originalGet = fixture.env.SIGNAL_DEDUPE_LOCK.get;
  fixture.env.SIGNAL_DEDUPE_LOCK.get = id => {
    const original = originalGet(id);
    return {
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const body = await request.clone().json();
        if (body.action === "begin_send") return Response.json({ started: false, state: "pending" });
        return original.fetch(request);
      }
    };
  };
  const result = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  });
  assert.equal(result.alertsSent, 0);
  assert.equal(fixture.sent.length, 0);
  assert.equal([...fixture.data.values()][0].state, "pending");
});

test("signal scheduler refuses an alert if an instrument or risk cap is violated", async () => {
  for (const changed of [
    { instrumentId: "DOGE-USDT-SWAP" },
    { riskPlan: { ...plan, notionalUsdt: 25.01 } },
    { riskPlan: { ...plan, estimatedTotalRiskUsdt: 0.251 } },
    { riskPlan: { ...plan, rewardRisk: 1.49 } },
    { riskPlan: { ...plan, marginMode: "cross" } },
    { signal: { signal: "BEARISH_RISK" } },
    { market: { marketDataAgeMs: 30001, marketDataTimestamp: now - 30001 } }
  ]) {
    const fixture = envWith();
    fixture.env.SIGNAL_PREVIEW.fetch = async () => new Response(JSON.stringify({
      ...payload, results: [{ ...item, ...changed }]
    }), { status: 200 });
    const result = await runOkxLiveSignalCronWorker(fixture.env, {
      fetchImpl: fixture.fetchImpl, clock: () => now
    });
    assert.equal(result.alertsSent, 0);
    assert.equal(fixture.sent.length, 0);
    assert.equal(fixture.data.size, 0);
  }
});

test("signal scheduler releases an atomic claim when market data becomes stale before delivery", async () => {
  const fixture = envWith();
  const ticks = [now, now, now + 200];
  fixture.env.SIGNAL_PREVIEW.fetch = async () => new Response(JSON.stringify({
    ...payload,
    results: [{ ...item, market: { ...item.market, marketDataTimestamp: now - 29900 } }]
  }), { status: 200 });
  const result = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => ticks.shift() ?? now + 200
  });
  assert.equal(result.alertsSent, 0);
  assert.equal(result.alertsSuppressed, 1);
  assert.equal(fixture.sent.length, 0);
  assert.equal(fixture.data.size, 0);
});

test("signal scheduler preserves an uncertain claim when Telegram delivery fails", async () => {
  const fixture = envWith();
  fixture.fetchImpl = async () => { throw new Error("network interrupted"); };
  await assert.rejects(() => runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_TELEGRAM_SEND_UNCERTAIN/);
  assert.equal([...fixture.data.values()][0].state, "uncertain");
});

test("Telegram 5xx JSON errors remain uncertain because non-delivery is not proven", async () => {
  const fixture = envWith({
    telegramResponse: new Response(JSON.stringify({
      ok: false, error: "Bad Gateway"
    }), { status: 502, headers: { "content-type": "application/json" } })
  });
  await assert.rejects(() => runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_TELEGRAM_RESPONSE_UNCERTAIN/);
  assert.equal([...fixture.data.values()][0].state, "uncertain");
});

test("conclusive Telegram rejection is retryable and honors retry_after without marking delivery uncertain", async () => {
  const fixture = envWith({
    telegramResponse: new Response(JSON.stringify({
      ok: false, error_code: 429, parameters: { retry_after: 120 }
    }), { status: 429, headers: { "content-type": "application/json" } })
  });
  await assert.rejects(() => runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_TELEGRAM_SEND_FAILED/);
  const record = [...fixture.data.values()][0];
  assert.equal(record.state, "rejected");
  assert.equal(record.retryAt, record.updatedAt + 120000);
  assert.equal(fixture.sent.length, 1);
});

test("signal scheduler rejects non-read-only or stale scan responses", async () => {
  const fixture = envWith({
    scanResponse: new Response(JSON.stringify({ ...payload, executionEnabled: true }), { status: 200 })
  });
  await assert.rejects(() => runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_PREVIEW_RESPONSE_UNHEALTHY/);
  const stale = envWith({
    scanResponse: new Response(JSON.stringify({ ...payload, scannedAt: now - 60001 }), { status: 200 })
  });
  await assert.rejects(() => runOkxLiveSignalCronWorker(stale.env, {
    fetchImpl: stale.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_SCAN_TIMESTAMP_INVALID/);
});

test("signal scheduler configuration keeps the two-minute Cron disabled and Preview-only", async () => {
  const raw = await readFile(new URL("../wrangler.live-signal-scheduler.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(raw);
  assert.deepEqual(config.triggers?.crons, ["*/2 * * * *"]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.vars?.OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED, "false");
  assert.deepEqual(config.durable_objects?.bindings, [{
    name: "SIGNAL_DEDUPE_LOCK", class_name: "OkxLiveSignalDedupeCoordinator"
  }]);
  assert.deepEqual(config.migrations, [{
    tag: "v1", new_sqlite_classes: ["OkxLiveSignalDedupeCoordinator"]
  }]);
  assert.equal(config.kv_namespaces, undefined);
});

test("scheduled handler logs only a sanitized failure code", async () => {
  const messages = [];
  const originalError = console.error;
  console.error = (...args) => messages.push(args);
  try {
    await assert.rejects(() => signalScheduler.scheduled({}, {
      OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED: "true"
    }), /LIVE_SIGNAL_CRON_CONFIG_INVALID/);
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(messages, [["LIVE_SIGNAL_CRON_FAILED", { code: "LIVE_SIGNAL_CRON_CONFIG_INVALID" }]]);
  assert.equal(JSON.stringify(messages).includes(token), false);
});


test("Durable Object fails closed on malformed pending and sent timestamps", async () => {
  const key = "live-signal-v1:BTC-USDT-SWAP:WATCH_LONG_SETUP";
  const replacementId = "66666666-6666-4666-8666-666666666666";
  const malformedRecords = [
    { state: "pending", claimId },
    { state: "pending", claimId, createdAt: "not-a-timestamp" },
    { state: "sent" },
    { state: "sent", updatedAt: "not-a-timestamp" },
    { state: "sent", updatedAt: Date.now() + 1000 }
  ];

  for (const record of malformedRecords) {
    const { data, storage } = createStorage();
    const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
    data.set(key, record);
    const response = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "claim", key, claimId: replacementId })
    }));
    const result = await response.json();
    assert.equal(result.claimed, false, JSON.stringify(record));
    assert.deepEqual(data.get(key), record);
  }
});

test("Durable Object rejects zero, fractional, future, and stale market timestamps at begin_send", async () => {
  const key = "live-signal-v1:ETH-USDT-SWAP:WATCH_LONG_SETUP";
  const invalidTimestamps = [0, Date.now() + 1000, Date.now() - 30001, 123.5, "not-a-timestamp"];

  for (const marketDataTimestamp of invalidTimestamps) {
    const { data, storage } = createStorage();
    const coordinator = new OkxLiveSignalDedupeCoordinator({ storage });
    const currentClaimId = "77777777-7777-4777-8777-777777777777";
    const claim = await coordinator.fetch(new Request("https://dedupe.internal/claim", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "claim", key, claimId: currentClaimId })
    }));
    assert.equal((await claim.json()).claimed, true);

    const response = await coordinator.fetch(new Request("https://dedupe.internal/begin_send", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "begin_send", key, claimId: currentClaimId, marketDataTimestamp })
    }));
    assert.equal((await response.json()).started, false, String(marketDataTimestamp));
    assert.equal(data.get(key).state, "pending");
  }
});
