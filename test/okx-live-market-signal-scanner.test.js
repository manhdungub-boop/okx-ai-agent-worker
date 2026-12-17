import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveMarketSignalScanner, buildOkxPreviewLongRiskPlan } from "../src/okx-live-market-signal-scanner.js";

const now = 1800000000000;
function candlePayload(instId) {
  const data = [];
  for (let i = 0; i < 50; i++) {
    const close = 50000 + i * 10;
    const ts = now - 300000 * (50 - i);
    data.push([String(ts), String(close - 5), String(close + 10), String(close - 10), String(close), "100", "1", "1", "1"]);
  }
  return { code: "0", source: "OKX_PUBLIC_REST", authenticated: false, instrumentId: instId, bar: "5m", data };
}
function market(instId) {
  return { source: "OKX_PUBLIC_REST", authenticated: false, instrumentId: instId,
    markPrice: 50500, lastPrice: 50500, bidPrice: 50499, askPrice: 50501, fundingRate: 0.0001,
    contractValue: instId.startsWith("BTC") ? 0.01 : 0.1,
    contractValueCurrency: instId.startsWith("BTC") ? "BTC" : "ETH",
    lotSize: 0.01, minSize: 0.01, tickSize: instId.startsWith("BTC") ? 0.1 : 0.01,
    marketDataTimestamp: now - 1000 };
}

test("Live scanner reads only fresh public candles and snapshots for BTC and ETH", async () => {
  const calls = [];
  const scanner = createOkxLiveMarketSignalScanner({
    clock: () => now,
    publicClient: {
      async getCandles(instId, bar, limit) { calls.push(["candles", instId, bar, limit]); return candlePayload(instId); },
      async getMarketSnapshot(instId) { calls.push(["market", instId]); return market(instId); }
    }
  });
  const result = await scanner.scanAll();
  assert.equal(result.mode, "live");
  assert.equal(result.readOnly, true);
  assert.equal(result.authenticated, false);
  assert.equal(result.ordersSubmitted, false);
  assert.equal(result.executionEnabled, false);
  assert.deepEqual(result.results.map(row => row.instrumentId), ["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
  assert.ok(result.results.every(row => row.execution.eligible === false && row.execution.ordersSubmitted === false));
  assert.equal(calls.length, 4);
});

test("Live scanner rejects stale and authenticated market data", async () => {
  const stale = createOkxLiveMarketSignalScanner({
    clock: () => now,
    publicClient: {
      async getCandles(instId) { return candlePayload(instId); },
      async getMarketSnapshot(instId) { return { ...market(instId), marketDataTimestamp: now - 60000 }; }
    }
  });
  await assert.rejects(() => stale.scanInstrument("BTC-USDT-SWAP"), /TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED/);
  const authenticated = createOkxLiveMarketSignalScanner({
    clock: () => now,
    publicClient: {
      async getCandles(instId) { return candlePayload(instId); },
      async getMarketSnapshot(instId) { return { ...market(instId), authenticated: true }; }
    }
  });
  await assert.rejects(() => authenticated.scanInstrument("ETH-USDT-SWAP"), /TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED/);
});

test("Live scanner rejects mismatched instrument identities in candles and market snapshots", async () => {
  const wrongCandles = createOkxLiveMarketSignalScanner({
    clock: () => now,
    publicClient: {
      async getCandles() { return candlePayload("ETH-USDT-SWAP"); },
      async getMarketSnapshot(instId) { return market(instId); }
    }
  });
  await assert.rejects(() => wrongCandles.scanInstrument("BTC-USDT-SWAP"), /TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED/);

  const wrongMarket = createOkxLiveMarketSignalScanner({
    clock: () => now,
    publicClient: {
      async getCandles(instId) { return candlePayload(instId); },
      async getMarketSnapshot() { return market("BTC-USDT-SWAP"); }
    }
  });
  await assert.rejects(() => wrongMarket.scanInstrument("ETH-USDT-SWAP"), /TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED/);
});

test("Live scanner allowlists only BTC and ETH linear USDT swaps and exposes no execution methods", async () => {
  const scanner = createOkxLiveMarketSignalScanner({
    publicClient: { getCandles: async instId => candlePayload(instId), getMarketSnapshot: async instId => market(instId) }
  });
  assert.equal(scanner.submitOrder, undefined);
  assert.equal(scanner.approveIntent, undefined);
  await assert.rejects(() => scanner.scanInstrument("DOGE-USDT-SWAP"), /INSTRUMENT_NOT_ALLOWED/);
});

test("Preview risk sizing uses contract value and enforces 0.25 USDT risk and 25 USDT notional caps", () => {
  const plan = buildOkxPreviewLongRiskPlan({
    entryPrice: 50501, atr14: 20, contractValue: 0.01,
    lotSize: 0.01, minSize: 0.01, tickSize: 0.1
  });
  assert.equal(plan.status, "SCENARIO_ONLY");
  assert.ok(plan.contractSize >= 0.01);
  assert.ok(plan.notionalUsdt <= 25);
  assert.ok(plan.estimatedTotalRiskUsdt <= 0.25);
  assert.ok(plan.rewardRisk >= 1.5);
  assert.ok((plan.takeProfit - plan.entryPrice) * 0.01 >=
    ((plan.entryPrice - plan.stopLoss) * 0.01 + plan.entryPrice * 0.01 * 0.002) * 1.5);
  assert.equal(plan.executionEligible, false);
});

test("Preview risk sizing blocks when exchange minimum contract size breaches risk cap", () => {
  const plan = buildOkxPreviewLongRiskPlan({
    entryPrice: 50501, atr14: 20, contractValue: 0.01,
    lotSize: 1, minSize: 1, tickSize: 0.1
  });
  assert.equal(plan.status, "BLOCKED");
  assert.equal(plan.code, "MINIMUM_CONTRACT_SIZE_EXCEEDS_PREVIEW_RISK_LIMIT");
  assert.ok(plan.minimumNotionalUsdt > 25 || plan.minimumEstimatedRiskUsdt > 0.25);
});

test("Preview risk sizing rejects malformed contract metadata", () => {
  const plan = buildOkxPreviewLongRiskPlan({
    entryPrice: 100, atr14: 1, contractValue: 0,
    lotSize: 0.01, minSize: 0.01, tickSize: 0.01
  });
  assert.equal(plan.status, "BLOCKED");
  assert.equal(plan.code, "CONTRACT_OR_PRICE_METADATA_INVALID");
});
