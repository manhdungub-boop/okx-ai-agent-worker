import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/index.js";
import { simulatePaperPortfolio } from "../src/paper-ledger.js";

const request = (path, method = "GET") =>
  new Request(`https://worker.example${path}`, { method });

const fakeTickerFetch = async (_url, init) => {
  assert.equal(init.method, "GET");
  return new Response(JSON.stringify({
    code: "0",
    data: [{ last: "100", bidPx: "99", askPx: "101", ts: "123456" }]
  }), { status: 200 });
};

test("health endpoint returns service status", async () => {
  const response = await handleRequest(request("/health"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    service: "okx-ai-agent-worker"
  });
});

test("status endpoint permanently reports trading writes disabled", async () => {
  const response = await handleRequest(request("/api/status"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.readOnly, true);
  assert.equal(body.demoExecutionEnabled, false);
  assert.equal(body.orderWritesEnabled, false);
  assert.equal(body.liveTradingEnabled, false);
});

test("paper status never submits or persists orders", async () => {
  const response = await handleRequest(request("/api/paper/status"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.execution, false);
  assert.equal(body.orderWrites, false);
  assert.equal(body.persistentPositions, false);
});

test("market ticker validates instrument before network access", async () => {
  let called = false;
  const fakeFetch = async () => {
    called = true;
    throw new Error("must not be called");
  };
  const response = await handleRequest(
    request("/api/market/ticker?instId=../../account"),
    {},
    fakeFetch
  );
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("market ticker uses only public GET market endpoint", async () => {
  let requestedUrl = "";
  const fakeFetch = async (url, init) => {
    requestedUrl = String(url);
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify({
      code: "0",
      data: [{ last: "95000", bidPx: "94999", askPx: "95001", ts: "123456" }]
    }), { status: 200 });
  };

  const response = await handleRequest(
    request("/api/market/ticker?instId=BTC-USDT"),
    {},
    fakeFetch
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.match(requestedUrl, /^https:\/\/www\.okx\.com\/api\/v5\/market\/ticker\?/);
  assert.equal(body.source, "OKX_PUBLIC_MARKET_DATA");
  assert.equal(body.ticker.last, "95000");
});

test("paper BUY estimate includes fees and adverse slippage without writing orders", async () => {
  const response = await handleRequest(
    request("/api/paper/estimate?instId=BTC-USDT&side=BUY&qty=2"),
    {},
    fakeTickerFetch
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.simulatedOnly, true);
  assert.equal(body.ordersSubmitted, false);
  assert.equal(body.positionsPersisted, false);
  assert.equal(body.estimate.entryFillPrice, 101.0505);
  assert.equal(body.estimate.exitFillPrice, 98.9505);
  assert.equal(body.estimate.entryFee, 0.202101);
  assert.equal(body.estimate.exitFee, 0.197901);
  assert.equal(body.estimate.netPnl, -4.600002);
});

test("paper SELL estimate models opposite-side exit and costs", async () => {
  const response = await handleRequest(
    request("/api/paper/estimate?instId=BTC-USDT&side=SELL&qty=2"),
    {},
    fakeTickerFetch
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.side, "SELL");
  assert.equal(body.estimate.entryFillPrice, 98.9505);
  assert.equal(body.estimate.exitFillPrice, 101.0505);
  assert.equal(body.estimate.netPnl, -4.600002);
});

test("paper estimate rejects invalid side and quantity before network access", async () => {
  let called = false;
  const noNetwork = async () => {
    called = true;
    throw new Error("must not be called");
  };
  const badSide = await handleRequest(
    request("/api/paper/estimate?side=HOLD&qty=1"),
    {},
    noNetwork
  );
  const badQuantity = await handleRequest(
    request("/api/paper/estimate?side=BUY&qty=0"),
    {},
    noNetwork
  );
  assert.equal(badSide.status, 400);
  assert.equal(badQuantity.status, 400);
  assert.equal(called, false);
});

test("non-GET requests are rejected", async () => {
  const response = await handleRequest(request("/api/status", "POST"));
  assert.equal(response.status, 405);
});

test("unknown paths return 404", async () => {
  const response = await handleRequest(request("/api/orders"));
  assert.equal(response.status, 404);
});


test("paper simulation computes fees, slippage, realized PnL and equity without persistence", async () => {
  const response = await handleRequest(new Request("https://worker.example/api/paper/simulate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      initialCash: 10000,
      trades: [
        { side: "BUY", qty: 1, price: 100 },
        { side: "SELL", qty: 1, price: 110 }
      ]
    })
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.simulatedOnly, true);
  assert.equal(body.ordersSubmitted, false);
  assert.equal(body.statePersisted, false);
  assert.equal(body.position.side, "FLAT");
  assert.equal(body.closedEvents, 1);
  assert.equal(body.wins, 1);
  assert.equal(body.losses, 0);
  assert.equal(body.netPnl, 9.685005);
  assert.equal(body.realizedNetPnl, 9.685005);
});

test("paper simulation blocks selling more than the held quantity", () => {
  assert.throws(() => simulatePaperPortfolio({
    initialCash: 1000,
    trades: [{ side: "SELL", qty: 1, price: 100 }]
  }), /SELL_EXCEEDS_PAPER_POSITION/);
});

test("paper simulation blocks insufficient cash and exposure breaches", () => {
  assert.throws(() => simulatePaperPortfolio({
    initialCash: 100,
    trades: [{ side: "BUY", qty: 2, price: 100 }]
  }), /MAX_EXPOSURE_EXCEEDED|INSUFFICIENT_PAPER_CASH/);
  assert.throws(() => simulatePaperPortfolio({
    initialCash: 1000,
    maxExposurePct: 10,
    trades: [{ side: "BUY", qty: 2, price: 100 }]
  }), /MAX_EXPOSURE_EXCEEDED/);
});

test("paper simulation validates input and limits trade count", () => {
  assert.throws(() => simulatePaperPortfolio({ initialCash: 1000, trades: [] }), /TRADES_MUST_CONTAIN/);
  assert.throws(() => simulatePaperPortfolio({
    initialCash: 1000,
    trades: [{ side: "HOLD", qty: 1, price: 100 }]
  }), /INVALID_TRADE_AT_INDEX_0/);
});

test("paper simulation route rejects malformed JSON and other POST routes", async () => {
  const malformed = await handleRequest(new Request("https://worker.example/api/paper/simulate", {
    method: "POST",
    body: "{"
  }));
  const forbidden = await handleRequest(new Request("https://worker.example/api/orders", {
    method: "POST",
    body: "{}"
  }));
  assert.equal(malformed.status, 400);
  assert.equal(forbidden.status, 405);
});


test("paper simulation accounts for partial closes and marks remaining inventory", () => {
  const result = simulatePaperPortfolio({
    initialCash: 10000,
    trades: [
      { side: "BUY", qty: 2, price: 100 },
      { side: "SELL", qty: 1, price: 110 }
    ],
    markPrice: 105
  });
  assert.equal(result.position.quantity, 1);
  assert.equal(result.position.side, "LONG");
  assert.equal(result.closedEvents, 1);
  assert.equal(result.wins, 1);
  assert.equal(result.cash, 9909.534955);
  assert.equal(result.position.marketValue, 105);
  assert.ok(result.equity > 0);
  assert.equal(result.statePersisted, false);
});

test("paper simulation rejects invalid cost assumptions and extreme prices", () => {
  assert.throws(() => simulatePaperPortfolio({
    initialCash: 1000,
    trades: [{ side: "BUY", qty: 1, price: 10 }]
  }, { feeRate: -0.1 }), /INVALID_FEE_RATE/);
  assert.throws(() => simulatePaperPortfolio({
    initialCash: 1000,
    trades: [{ side: "BUY", qty: 1, price: 10 }]
  }, { slippageRate: 1 }), /INVALID_SLIPPAGE_RATE/);
  assert.throws(() => simulatePaperPortfolio({
    initialCash: 1000,
    trades: [{ side: "BUY", qty: 1, price: 1e13 }]
  }), /INVALID_TRADE_AT_INDEX_0/);
  assert.throws(() => simulatePaperPortfolio({
    initialCash: 1000,
    trades: [{ side: "BUY", qty: 1, price: 10 }],
    markPrice: 1e13
  }), /INVALID_MARK_PRICE/);
});

test("paper simulation rejects oversized request bodies", async () => {
  const response = await handleRequest(new Request("https://worker.example/api/paper/simulate", {
    method: "POST",
    headers: { "content-length": "20000" },
    body: JSON.stringify({ initialCash: 1000, trades: [{ side: "BUY", qty: 1, price: 10 }] })
  }));
  assert.equal(response.status, 413);
});



test("OKX order book endpoint returns spread and depth metrics from public GET only", async () => {
  const now = Date.now();
  let requestedUrl = "";
  const fakeFetch = async (url, init) => {
    requestedUrl = String(url);
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify({
      code: "0",
      data: [{
        ts: String(now),
        bids: [["100", "2"], ["99.5", "3"]],
        asks: [["101", "1"], ["101.5", "4"]]
      }]
    }), { status: 200 });
  };
  const response = await handleRequest(request("/api/market/orderbook?instId=BTC-USDT&sz=2"), {}, fakeFetch);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.match(requestedUrl, /^https:\/\/www\.okx\.com\/api\/v5\/market\/books\?/);
  assert.equal(body.source, "OKX_PUBLIC_ORDERBOOK");
  assert.equal(body.readOnly, true);
  assert.equal(body.bestBid, 100);
  assert.equal(body.bestAsk, 101);
  assert.equal(body.spread, 1);
  assert.equal(body.bidDepthQty, 5);
  assert.equal(body.askDepthQty, 5);
  assert.equal(body.depthImbalance, 0);
});

test("OKX order book endpoint validates symbol and depth before network access", async () => {
  let called = false;
  const noNetwork = async () => { called = true; throw new Error("must not call"); };
  const badSymbol = await handleRequest(request("/api/market/orderbook?instId=BTC-USDT-SWAP"), {}, noNetwork);
  const badDepth = await handleRequest(request("/api/market/orderbook?instId=BTC-USDT&sz=100"), {}, noNetwork);
  assert.equal(badSymbol.status, 400);
  assert.equal(badDepth.status, 400);
  assert.equal(called, false);
});

test("cross-exchange routes are no longer available in OKX-only scope", async () => {
  const scan = await handleRequest(request("/api/arbitrage/scan", "GET"));
  const analyze = await handleRequest(request("/api/arbitrage/analyze", "GET"));
  assert.equal(scan.status, 404);
  assert.equal(analyze.status, 404);
});


test("OKX signal endpoint fetches public candles using GET and never submits orders", async () => {
  const now = Date.now();
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const close = 100 + i * 0.1;
    rows.push([String(now - 300000 - (39 - i) * 300000), String(close - 0.05), String(close + 0.2), String(close - 0.2), String(close), "10", "10", "1000", "1"]);
  }
  let calledUrl = "";
  const fakeFetch = async (url, init) => {
    calledUrl = String(url);
    assert.equal(init.method, "GET");
    return new Response(JSON.stringify({ code: "0", data: rows.reverse() }), { status: 200 });
  };
  const response = await handleRequest(request("/api/signal?instId=BTC-USDT&bar=5m&limit=40"), {}, fakeFetch);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.match(calledUrl, /^https:\/\/www\.okx\.com\/api\/v5\/market\/candles\?/);
  assert.equal(body.source, "OKX_PUBLIC_CLOSED_CANDLES");
  assert.equal(body.readOnly, true);
  assert.equal(body.ordersSubmitted, false);
  assert.equal(body.candlesUsed, 40);
});

test("OKX signal endpoint validates candle count before calling exchange", async () => {
  let called = false;
  const noNetwork = async () => { called = true; throw new Error("must not call"); };
  const response = await handleRequest(request("/api/signal?instId=BTC-USDT&limit=10"), {}, noNetwork);
  assert.equal(response.status, 400);
  assert.equal(called, false);
});
