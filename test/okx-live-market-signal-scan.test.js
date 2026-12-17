import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveMarketSignalScanHandler } from "../src/okx-live-market-signal-scan.js";

const request = method => new Request("https://preview.invalid/api/live/market/signals", { method });

test("Live market signal endpoint requires reviewer authentication", async () => {
  const handler = createOkxLiveMarketSignalScanHandler({
    authenticateRequest: async () => null,
    fetchImpl: async () => { throw new Error("must not fetch market data"); }
  });
  const response = await handler(request("GET"));
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "REVIEWER_AUTHENTICATION_REQUIRED");
});

test("Live market signal endpoint rejects non-reviewer and non-GET requests", async () => {
  const handler = createOkxLiveMarketSignalScanHandler({
    authenticateRequest: async () => ({ roles: ["viewer"] }),
    fetchImpl: async () => { throw new Error("must not fetch market data"); }
  });
  assert.equal((await handler(request("GET")).then(r => r.status)), 401);
  const post = await handler(request("POST"));
  assert.equal(post.status, 405);
});

test("Live market signal handler returns read-only scan for reviewer", async () => {
  const now = 1800000000000;
  const handler = createOkxLiveMarketSignalScanHandler({
    authenticateRequest: async () => ({ roles: ["reviewer"] }),
    clock: () => now,
    fetchImpl: async url => {
      const parsed = new URL(url);
      const instId = parsed.searchParams.get("instId");
      let data;
      if (parsed.pathname.endsWith("/candles")) {
        data = Array.from({ length: 50 }, (_, i) => {
          const close = 50000 + i * 10;
          return [String(now - 300000 * (50 - i)), String(close - 5), String(close + 10),
            String(close - 10), String(close), "100", "1", "1", "1"];
        });
      } else if (parsed.pathname.endsWith("/ticker")) {
        data = [{ instId, last: "50500", bidPx: "50499", askPx: "50501", ts: String(now - 1000) }];
      } else if (parsed.pathname.endsWith("/mark-price")) {
        data = [{ instId, markPx: "50500", ts: String(now - 1000) }];
      } else if (parsed.pathname.endsWith("/funding-rate")) {
        data = [{ instId, fundingRate: "0.0001", nextFundingTime: String(now + 100000) }];
      } else {
        data = [{ instId, instType: "SWAP", baseCcy: instId.startsWith("BTC") ? "BTC" : "ETH",
          ctType: "linear", ctVal: "0.01", ctValCcy: "BTC", settleCcy: "USDT",
          lotSz: "1", minSz: "1", tickSz: "0.1", state: "live" }];
      }
      return new Response(JSON.stringify({ code: "0", data }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
  });
  const response = await handler(request("GET"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.mode, "live");
  assert.equal(body.readOnly, true);
  assert.equal(body.ordersSubmitted, false);
  assert.equal(body.results.length, 2);
});
