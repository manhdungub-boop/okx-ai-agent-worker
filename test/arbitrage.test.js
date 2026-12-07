import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCrossExchangeQuotes } from "../src/arbitrage.js";

const nowMs = 1_800_000_000_000;
const quote = (exchange, bid, ask, overrides = {}) => ({
  exchange,
  instrument: "BTC-USDT",
  bid,
  ask,
  timestamp: nowMs - 1000,
  feeRate: 0.001,
  ...overrides
});

test("arbitrage analyzer ranks profitable cross-exchange opportunities after costs", () => {
  const result = analyzeCrossExchangeQuotes({
    instrument: "BTC-USDT",
    nowMs,
    quotes: [
      quote("binance", 99.8, 100),
      quote("okx", 102.8, 103),
      quote("bybit", 101.5, 101.7)
    ]
  });
  assert.equal(result.mode, "paper");
  assert.equal(result.readOnly, true);
  assert.equal(result.ordersSubmitted, false);
  assert.equal(result.orderWritesEnabled, false);
  assert.equal(result.liveTradingEnabled, false);
  assert.equal(result.bestOpportunity.buyExchange, "binance");
  assert.equal(result.bestOpportunity.sellExchange, "okx");
  assert.equal(result.bestOpportunity.profitableAfterCosts, true);
  assert.ok(result.bestOpportunity.netEdgePerUnit < result.bestOpportunity.grossEdgePerUnit);
});

test("fees, slippage and transfer cost can turn a gross spread unprofitable", () => {
  const result = analyzeCrossExchangeQuotes({
    instrument: "BTC-USDT",
    nowMs,
    slippageRate: 0.002,
    transferCostPerUnit: 0.5,
    quotes: [quote("binance", 99.9, 100), quote("okx", 100.2, 100.3)]
  });
  assert.ok(result.bestOpportunity.grossEdgePerUnit > 0);
  assert.ok(result.bestOpportunity.netEdgePerUnit < 0);
  assert.equal(result.bestOpportunity.profitableAfterCosts, false);
});

test("stale and future quotes are excluded", () => {
  const result = analyzeCrossExchangeQuotes({
    instrument: "BTC-USDT",
    nowMs,
    maxAgeMs: 10_000,
    quotes: [
      quote("binance", 99, 100, { timestamp: nowMs - 20_000 }),
      quote("okx", 102, 103),
      quote("bybit", 101, 102, { timestamp: nowMs + 10_000 })
    ]
  });
  assert.equal(result.evaluatedQuotes, 1);
  assert.equal(result.rejectedQuotes.stale, 1);
  assert.equal(result.rejectedQuotes.future, 1);
  assert.equal(result.bestOpportunity, null);
});

test("duplicate exchange snapshots are ignored after the first valid quote", () => {
  const result = analyzeCrossExchangeQuotes({
    instrument: "BTC-USDT",
    nowMs,
    quotes: [
      quote("binance", 99, 100),
      quote("binance", 98, 99),
      quote("okx", 102, 103)
    ]
  });
  assert.equal(result.evaluatedQuotes, 2);
  assert.equal(result.rejectedQuotes.duplicate, 1);
});

test("invalid symbols, venues, prices and fee assumptions are rejected", () => {
  assert.throws(() => analyzeCrossExchangeQuotes({
    instrument: "BTC-USDT-SWAP",
    nowMs,
    quotes: [quote("binance", 99, 100), quote("okx", 102, 103)]
  }), /INVALID_SPOT_INSTRUMENT/);
  const unsupportedVenue = analyzeCrossExchangeQuotes({
    instrument: "BTC-USDT",
    nowMs,
    quotes: [quote("binance", 99, 100), quote("unknown", 102, 103)]
  });
  assert.equal(unsupportedVenue.evaluatedQuotes, 1);
  assert.equal(unsupportedVenue.rejectedQuotes.invalid, 1);
  const result = analyzeCrossExchangeQuotes({
    instrument: "BTC-USDT",
    nowMs,
    quotes: [
      quote("binance", 101, 100),
      quote("okx", 102, 103, { feeRate: 0.5 })
    ]
  });
  assert.equal(result.evaluatedQuotes, 0);
  assert.equal(result.rejectedQuotes.invalid, 2);
});

test("input limits prevent excessive or nonsensical analysis", () => {
  const base = { instrument: "BTC-USDT", nowMs, quotes: [quote("binance", 99, 100), quote("okx", 102, 103)] };
  assert.throws(() => analyzeCrossExchangeQuotes({ ...base, maxAgeMs: 999 }), /INVALID_MAX_AGE/);
  assert.throws(() => analyzeCrossExchangeQuotes({ ...base, slippageRate: 0.1 }), /INVALID_SLIPPAGE_RATE/);
  assert.throws(() => analyzeCrossExchangeQuotes({ ...base, transferCostPerUnit: -1 }), /INVALID_TRANSFER_COST/);
});
