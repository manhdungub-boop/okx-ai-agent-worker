import test from "node:test";
import assert from "node:assert/strict";
import { fetchPublicSpotQuote, scanPublicSpotQuotes } from "../src/exchange-market-data.js";

const now = 1_800_000_000_000;
const payloads = {
  binance: { bidPrice: "99", askPrice: "101" },
  okx: { code: "0", data: [{ bidPx: "99", askPx: "101", ts: String(now) }] },
  bitget: { code: "00000", data: { bids: [["99", "1"]], asks: [["101", "1"]], ts: String(now) } },
  bybit: { retCode: 0, time: now, result: { list: [{ bid1Price: "99", ask1Price: "101" }] } },
  gateio: { bids: [["99", "1"]], asks: [["101", "1"]] },
  kucoin: { code: "200000", data: { bestBid: "99", bestAsk: "101", time: now } },
  mexc: { bidPrice: "99", askPrice: "101" }
};

const fakeFetch = async url => {
  const host = new URL(url).hostname;
  const exchange = Object.entries({
    "api.binance.com": "binance",
    "www.okx.com": "okx",
    "api.bitget.com": "bitget",
    "api.bybit.com": "bybit",
    "api.gateio.ws": "gateio",
    "api.kucoin.com": "kucoin",
    "api.mexc.com": "mexc"
  }).find(([domain]) => domain === host)?.[1];
  if (!exchange) throw new Error("unexpected host");
  return new Response(JSON.stringify(payloads[exchange]), { status: 200 });
};

test("all seven public adapters normalize best bid/ask without credentials", async () => {
  for (const exchange of Object.keys(payloads)) {
    const quote = await fetchPublicSpotQuote(exchange, "BTC-USDT", 0.001, fakeFetch, () => now);
    assert.equal(quote.exchange, exchange);
    assert.equal(quote.instrument, "BTC-USDT");
    assert.equal(quote.bid, 99);
    assert.equal(quote.ask, 101);
    assert.equal(quote.feeRate, 0.001);
    assert.ok(quote.timestamp > 0);
    assert.equal(quote.observedAt, now);
  }
});

test("exchange adapter constructs fixed public spot endpoints and GET-only requests", async () => {
  const calls = [];
  const fetchSpy = async (url, init) => {
    calls.push({ url: String(url), method: init.method });
    return fakeFetch(url);
  };
  for (const exchange of Object.keys(payloads)) {
    await fetchPublicSpotQuote(exchange, "BTC-USDT", 0.001, fetchSpy, () => now);
  }
  assert.equal(calls.length, 7);
  assert.ok(calls.every(call => call.method === "GET"));
  assert.ok(calls.every(call => new URL(call.url).protocol === "https:"));
  assert.ok(calls.every(call => !call.url.includes("apiKey") && !call.url.includes("secret")));
});

test("scan reports individual exchange failures and does not abort remaining venues", async () => {
  const scan = await scanPublicSpotQuotes({
    instrument: "BTC-USDT",
    exchanges: ["binance", "okx", "mexc"],
    feeRates: { binance: 0.001, okx: 0.001, mexc: 0.001 }
  }, async url => {
    if (new URL(url).hostname === "www.okx.com") return new Response("upstream down", { status: 503 });
    return fakeFetch(url);
  }, () => now);
  assert.equal(scan.exchangesRequested, 3);
  assert.equal(scan.successfulQuotes, 2);
  assert.equal(scan.failedQuotes, 1);
  assert.equal(scan.results.find(x => x.exchange === "okx").ok, false);
});

test("scan validates instruments, venue lists and explicit fee assumptions", async () => {
  const base = { instrument: "BTC-USDT", exchanges: ["binance", "okx"], feeRates: { binance: 0.001, okx: 0.001 } };
  await assert.rejects(() => scanPublicSpotQuotes({ ...base, instrument: "BTC-USDT-SWAP" }), /INVALID_SPOT_INSTRUMENT/);
  await assert.rejects(() => scanPublicSpotQuotes({ ...base, exchanges: ["binance", "binance"] }), /INVALID_OR_DUPLICATE_EXCHANGE/);
  await assert.rejects(() => scanPublicSpotQuotes({ ...base, feeRates: { binance: 0.001 } }), /VALID_FEE_RATE_REQUIRED/);
  await assert.rejects(() => scanPublicSpotQuotes({ ...base, feeRates: { binance: 0.001, okx: 0.5 } }), /VALID_FEE_RATE_REQUIRED/);
});
