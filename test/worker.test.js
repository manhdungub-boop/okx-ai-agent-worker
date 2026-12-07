import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/index.js";

const request = (path, method = "GET") =>
  new Request(`https://worker.example${path}`, { method });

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
  let requestedMethod = "";
  const fakeFetch = async (url, init) => {
    requestedUrl = String(url);
    requestedMethod = init.method;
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
  assert.equal(requestedMethod, "GET");
  assert.match(requestedUrl, /^https:\/\/www\.okx\.com\/api\/v5\/market\/ticker\?/);
  assert.equal(body.source, "OKX_PUBLIC_MARKET_DATA");
  assert.equal(body.ticker.last, "95000");
});

test("non-GET requests are rejected", async () => {
  const response = await handleRequest(request("/api/status", "POST"));
  assert.equal(response.status, 405);
});

test("unknown paths return 404", async () => {
  const response = await handleRequest(request("/api/orders"));
  assert.equal(response.status, 404);
});
