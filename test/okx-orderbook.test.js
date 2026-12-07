import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOkxOrderBook } from "../src/okx-orderbook.js";

const now = 1_800_000_000_000;
const payload = (overrides = {}) => ({
  code: "0",
  data: [{
    ts: String(now),
    bids: [["100", "2"], ["99.5", "3"]],
    asks: [["101", "1"], ["101.5", "4"]],
    ...overrides
  }]
});

test("computes OKX best bid/ask, spread, depth and imbalance", () => {
  const result = analyzeOkxOrderBook(payload(), "BTC-USDT", now);
  assert.equal(result.source, "OKX_PUBLIC_ORDERBOOK");
  assert.equal(result.readOnly, true);
  assert.equal(result.bestBid, 100);
  assert.equal(result.bestAsk, 101);
  assert.equal(result.midpoint, 100.5);
  assert.equal(result.spread, 1);
  assert.equal(result.spreadBps, 99.50248756);
  assert.equal(result.bidDepthQty, 5);
  assert.equal(result.askDepthQty, 5);
  assert.equal(result.depthImbalance, 0);
  assert.equal(result.stale, false);
});

test("rejects stale and future order book timestamps", () => {
  assert.throws(() => analyzeOkxOrderBook(payload({ ts: String(now - 6000) }), "BTC-USDT", now), /STALE_ORDERBOOK/);
  assert.throws(() => analyzeOkxOrderBook(payload({ ts: String(now + 3000) }), "BTC-USDT", now), /FUTURE_ORDERBOOK_TIMESTAMP/);
});

test("rejects malformed levels, crossed books and unsorted depth", () => {
  assert.throws(() => analyzeOkxOrderBook(payload({ bids: [["0", "1"]], asks: [["101", "1"]] }), "BTC-USDT", now), /INVALID_ORDERBOOK_LEVEL/);
  assert.throws(() => analyzeOkxOrderBook(payload({ bids: [["102", "1"]], asks: [["101", "1"]] }), "BTC-USDT", now), /CROSSED_ORDERBOOK/);
  assert.throws(() => analyzeOkxOrderBook(payload({ bids: [["99", "1"], ["100", "1"]] }), "BTC-USDT", now), /UNSORTED_BIDS/);
  assert.throws(() => analyzeOkxOrderBook(payload({ asks: [["102", "1"], ["101", "1"]] }), "BTC-USDT", now), /UNSORTED_ASKS/);
});

test("rejects unsupported instruments, invalid response and excessive depth", () => {
  assert.throws(() => analyzeOkxOrderBook(payload(), "BTC-USDT-SWAP", now), /INVALID_SPOT_INSTRUMENT/);
  assert.throws(() => analyzeOkxOrderBook({ code: "50000", data: [] }, "BTC-USDT", now), /OKX_ORDERBOOK_RESPONSE_ERROR/);
  assert.throws(() => analyzeOkxOrderBook(payload({ bids: Array(51).fill(["100", "1"]) }), "BTC-USDT", now), /INVALID_ORDERBOOK_DEPTH/);
});
