import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import signalScheduler, { runOkxLiveSignalCronWorker } from "../src/okx-live-signal-scheduler.js";

const token = "c".repeat(48);
const now = 1800000000000;
const plan = {
  status: "SCENARIO_ONLY", side: "long", entryType: "limit_reference",
  executionEligible: false, marginMode: "isolated", leverageCap: 2,
  entryPrice: 100, stopLoss: 90, takeProfit: 115,
  contractSize: 0.01, notionalUsdt: 1,
  estimatedTotalRiskUsdt: 0.12, rewardRisk: 1.5
};
const item = {
  instrumentId: "BTC-USDT-SWAP", alert: "WATCH_LONG_SETUP",
  signal: { signal: "BULLISH_SETUP" }, market: { marketDataAgeMs: 1000, marketDataTimestamp: now - 1000 },
  riskPlan: plan, execution: { eligible: false, ordersSubmitted: false }
};
const payload = {
  mode: "live", readOnly: true, authenticated: false,
  ordersSubmitted: false, executionEnabled: false,
  scannedAt: now, results: [item]
};
function envWith({ kv = new Map(), scanResponse, telegramResponse } = {}) {
  const sent = [];
  const writes = [];
  const deleted = [];
  const store = {
    async get(key) { return kv.get(key) ?? null; },
    async put(key, value, options) { kv.set(key, value); writes.push({ key, value, options }); },
    async delete(key) { kv.delete(key); deleted.push(key); }
  };
  return {
    sent, writes, deleted, kv,
    env: {
      OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED: "true",
      CRON_TOKEN: token,
      OKX_LIVE_SIGNAL_TELEGRAM_BOT_TOKEN: "telegram-secret",
      OKX_LIVE_SIGNAL_TELEGRAM_CHAT_ID: "123456",
      OKX_LIVE_SIGNAL_DEDUPE: store,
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

test("signal scheduler requires Telegram and KV configuration before scanning", async () => {
  const fixture = envWith();
  delete fixture.env.OKX_LIVE_SIGNAL_TELEGRAM_CHAT_ID;
  await assert.rejects(() => runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_CRON_CONFIG_INVALID/);
});

test("signal scheduler sends a qualified read-only alert once and stores a six-hour dedupe key", async () => {
  const fixture = envWith();
  const result = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  });
  assert.deepEqual(result, {
    status: "OK", scannedAt: now, alertsSent: 1,
    alertsSuppressed: 0, ordersSubmitted: false, executionEnabled: false
  });
  assert.equal(fixture.sent.length, 1);
  assert.equal(fixture.sent[0].body.chat_id, "123456");
  assert.match(fixture.sent[0].body.text, /KHÔNG tự đặt lệnh/);
  assert.equal(fixture.writes.length, 2);
  assert.match(fixture.writes[0].key, /:pending$/);
  assert.match(fixture.writes[1].key, /:sent$/);
  assert.notEqual(fixture.writes[0].key, fixture.writes[1].key);
  assert.deepEqual(JSON.parse(fixture.writes[0].value), { state: "pending", reservedAt: now });
  assert.deepEqual(JSON.parse(fixture.writes[1].value), { state: "sent", sentAt: now });
  assert.equal(fixture.writes[0].options.expirationTtl, 60);
  assert.equal(fixture.writes[1].options.expirationTtl, 21600);
});

test("signal scheduler refuses an alert if any approved instrument or risk cap is violated", async () => {
  for (const changed of [
    { instrumentId: "DOGE-USDT-SWAP" },
    { riskPlan: { ...plan, notionalUsdt: 25.01 } },
    { riskPlan: { ...plan, estimatedTotalRiskUsdt: 0.251 } },
    { riskPlan: { ...plan, rewardRisk: 1.49 } },
    { riskPlan: { ...plan, marginMode: "cross" } },
    { signal: { signal: "BEARISH_RISK" } },
    { market: { marketDataAgeMs: 30001 } }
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
    assert.equal(fixture.writes.length, 0);
  }
});

test("signal scheduler rechecks per-instrument market freshness immediately before delivery", async () => {
  const fixture = envWith();
  const ticks = [now, now, now + 200];
  fixture.env.SIGNAL_PREVIEW.fetch = async () => new Response(JSON.stringify({
    ...payload,
    results: [{
      ...item,
      market: { ...item.market, marketDataTimestamp: now - 29900 }
    }]
  }), { status: 200 });
  const result = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => ticks.shift() ?? now + 200
  });
  assert.equal(result.alertsSent, 0);
  assert.equal(result.alertsSuppressed, 1);
  assert.equal(fixture.sent.length, 0);
  assert.equal(fixture.writes.length, 1);
  assert.match(fixture.writes[0].key, /:pending$/);
  assert.equal(fixture.writes[0].options.expirationTtl, 60);
});

test("signal scheduler skips market data already older than the 30-second limit", async () => {
  const fixture = envWith();
  fixture.env.SIGNAL_PREVIEW.fetch = async () => new Response(JSON.stringify({
    ...payload,
    results: [{
      ...item,
      market: { ...item.market, marketDataTimestamp: now - 30001 }
    }]
  }), { status: 200 });
  const result = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  });
  assert.equal(result.alertsSent, 0);
  assert.equal(fixture.sent.length, 0);
  assert.equal(fixture.writes.length, 0);
});

test("signal scheduler suppresses an identical alert already present in KV", async () => {
  const fixture = envWith();
  const first = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  });
  // Simulate expiry of the short pending reservation; the six-hour sent marker must still suppress.
  fixture.kv.delete("live-signal-v1:BTC-USDT-SWAP:WATCH_LONG_SETUP:pending");
  fixture.env.SIGNAL_PREVIEW.fetch = async () => new Response(JSON.stringify({
    ...payload,
    results: [{
      ...item,
      riskPlan: {
        ...plan, entryPrice: 101, stopLoss: 90, takeProfit: 118,
        notionalUsdt: 1.01, estimatedTotalRiskUsdt: 0.13
      }
    }]
  }), { status: 200 });
  const second = await runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  });
  assert.equal(first.alertsSent, 1);
  assert.equal(fixture.kv.has("live-signal-v1:BTC-USDT-SWAP:WATCH_LONG_SETUP:sent"), true);
  // Expire the short-lived reservation so this assertion proves the six-hour
  // sent marker suppresses repeats independently of the pending marker.
  fixture.kv.delete("live-signal-v1:BTC-USDT-SWAP:WATCH_LONG_SETUP:pending");
  assert.equal(second.alertsSent, 0);
  assert.equal(second.alertsSuppressed, 1);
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

test("signal scheduler rejects Telegram failures without marking the signal as delivered", async () => {
  const fixture = envWith({
    telegramResponse: new Response(JSON.stringify({ ok: false }), { status: 400 })
  });
  await assert.rejects(() => runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_TELEGRAM_SEND_FAILED/);
  assert.equal(fixture.writes.length, 1);
  assert.equal(fixture.deleted.length, 0);
  assert.match(fixture.writes[0].key, /:pending$/);
  assert.equal(fixture.writes[0].options.expirationTtl, 60);
});

test("signal scheduler preserves a pending reservation when Telegram delivery is uncertain", async () => {
  const fixture = envWith();
  fixture.fetchImpl = async () => { throw new Error("network interrupted"); };
  await assert.rejects(() => runOkxLiveSignalCronWorker(fixture.env, {
    fetchImpl: fixture.fetchImpl, clock: () => now
  }), /LIVE_SIGNAL_TELEGRAM_SEND_UNCERTAIN/);
  assert.equal(fixture.writes.length, 2);
  assert.equal(fixture.deleted.length, 0);
  assert.match(fixture.writes[0].key, /:pending$/);
  assert.match(fixture.writes[1].key, /:uncertain$/);
  assert.equal(fixture.writes[0].options.expirationTtl, 60);
  assert.equal(fixture.writes[1].options.expirationTtl, 21600);
});

test("signal scheduler configuration keeps its two-minute Cron disabled and Preview-only", async () => {
  const raw = await readFile(new URL("../wrangler.live-signal-scheduler.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(raw);
  assert.deepEqual(config.triggers?.crons, ["*/2 * * * *"]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.vars?.OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED, "false");
  assert.deepEqual(config.services, [{ binding: "SIGNAL_PREVIEW", service: "okx-ai-agent-preview" }]);
  assert.deepEqual(config.kv_namespaces, [{
    binding: "OKX_LIVE_SIGNAL_DEDUPE",
    id: "ed39f0f17844446795d34f06542472ef"
  }]);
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
