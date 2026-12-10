import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveReadOnlyClient } from "../src/okx-live-readonly-client.js";

const signer = {
  mode: "live", readOnly: true,
  signGet: async path => ({ "x-signed-path": path })
};
const jsonResponse = data => new Response(JSON.stringify({ code: "0", data }), {
  status: 200, headers: { "content-type": "application/json" }
});

test("Live client requires explicit read-only Live signer", () => {
  assert.throws(() => createOkxLiveReadOnlyClient({ mode: "demo", readOnly: true, signer }), /LIVE_MODE_REQUIRED/);
  assert.throws(() => createOkxLiveReadOnlyClient({ mode: "live", readOnly: false, signer }), /READ_ONLY_MODE_REQUIRED/);
  assert.throws(() => createOkxLiveReadOnlyClient({ mode: "live", readOnly: true, signer: {} }), /READ_ONLY_MODE_REQUIRED/);
});

test("Live client calls only fixed GET account endpoints", async () => {
  const seen = [];
  const client = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), method: init.method, path: init.headers["x-signed-path"], redirect: init.redirect });
      return jsonResponse([]);
    }
  });
  for (const read of [client.getAccountConfig, client.getBalance, client.getPositions, client.getAccountPositionRisk]) {
    const result = await read();
    assert.equal(result.mode, "live");
    assert.equal(result.readOnly, true);
    assert.equal(result.source, "OKX_LIVE_PRIVATE_READ");
  }
  assert.equal(seen.length, 4);
  assert.ok(seen.every(item => item.method === "GET" && item.url.startsWith("https://openapi.okx.com/api/v5/account/")));
  assert.ok(seen.every(item => item.url.endsWith(item.path)));
  assert.ok(seen.every(item => item.redirect === "manual"));
});

test("Live client follows a same-path redirect only between allowlisted OKX REST hosts", async () => {
  const seen = [];
  const path = "/api/v5/account/balance";
  const client = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), method: init.method, headers: init.headers, redirect: init.redirect });
      if (String(url).startsWith("https://openapi.okx.com/")) {
        return new Response(null, { status: 307, headers: { location: "https://www.okx.com" + path } });
      }
      return jsonResponse([]);
    }
  });
  const result = await client.getBalance();
  assert.equal(result.readOnly, true);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].redirect, "manual");
  assert.equal(seen[1].url, "https://www.okx.com" + path);
  assert.deepEqual(seen[0].headers, seen[1].headers);
});

test("Live client rejects redirects to untrusted hosts and changed signed paths", async () => {
  const untrusted = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async () => new Response(null, {
      status: 302, headers: { location: "https://attacker.example/api/v5/account/balance" }
    })
  });
  await assert.rejects(() => untrusted.getBalance(), /OKX_LIVE_REDIRECT_REJECTED/);

  const changedPath = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async () => new Response(null, {
      status: 302, headers: { location: "https://www.okx.com/api/v5/trade/order" }
    })
  });
  await assert.rejects(() => changedPath.getBalance(), /OKX_LIVE_REDIRECT_REJECTED/);
});

test("Live client rejects malformed or non-OKX API responses", async () => {
  const client = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async () => new Response(JSON.stringify({ code: "51000", data: [] }), {
      status: 200, headers: { "content-type": "application/json" }
    })
  });
  await assert.rejects(() => client.getBalance(), /OKX_LIVE_API_ERROR/);
});
test("Live client exposes only a sanitized upstream code for non-200 JSON errors", async () => {
  const client = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async () => new Response(JSON.stringify({ code: "50119", msg: "do not expose upstream message" }), {
      status: 401, headers: { "content-type": "application/json" }
    })
  });
  await assert.rejects(client.getBalance(), error => {
    assert.equal(error.message, "OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50119");
    assert.equal(error.message.includes("do not expose"), false);
    return true;
  });
});

function oversizedStreamResponse(status, content) {
  const bytes = new TextEncoder().encode(content);
  const chunkSize = 64 * 1024;
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(bytes.slice(offset, offset + chunkSize));
  }
  const stats = { pulls: 0, cancelled: false };
  const body = new ReadableStream({
    pull(controller) {
      stats.pulls += 1;
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() {
      stats.cancelled = true;
    }
  });
  return {
    response: new Response(body, { status, headers: { "content-type": "application/json" } }),
    stats,
    totalChunks: Math.ceil(bytes.length / chunkSize)
  };
}

test("Live client cancels oversized success and error bodies while streaming", async () => {
  const successStream = oversizedStreamResponse(
    200, JSON.stringify({ code: "0", data: [] }) + " ".repeat(512 * 1024)
  );
  const tooLargeSuccess = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async () => successStream.response
  });
  await assert.rejects(() => tooLargeSuccess.getBalance(), /OKX_LIVE_RESPONSE_TOO_LARGE/);
  assert.equal(successStream.stats.cancelled, true);
  assert.ok(successStream.stats.pulls < successStream.totalChunks,
    "success response should be cancelled before the remaining chunks are drained");

  const errorStream = oversizedStreamResponse(
    401, JSON.stringify({ code: "50119", msg: "x".repeat(512 * 1024) })
  );
  const tooLargeError = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async () => errorStream.response
  });
  await assert.rejects(() => tooLargeError.getBalance(), error => {
    assert.equal(error.message, "OKX_LIVE_HTTP_ERROR_401");
    assert.equal(error.message.includes("50119"), false);
    return true;
  });
  assert.equal(errorStream.stats.cancelled, true);
  assert.ok(errorStream.stats.pulls < errorStream.totalChunks,
    "error response should be cancelled before the remaining chunks are drained");
});


test("Live read-only client signs exact GET order and algo lookups only", async () => {
  const seen=[];
  const client=createOkxLiveReadOnlyClient({mode:"live",readOnly:true,signer,fetchImpl:async(url,init)=>{seen.push({url:String(url),method:init.method,path:init.headers["x-signed-path"]});return jsonResponse([]);}});
  const order=await client.getOrderByClientId("BTC-USDT-SWAP","LiveOrder0001");
  const algo=await client.getAlgoOrderByClientId("LiveProtect0001");
  assert.equal(order.source,"OKX_LIVE_PRIVATE_READ");
  assert.equal(algo.source,"OKX_LIVE_PRIVATE_READ");
  assert.equal(seen.length,2);
  assert.ok(seen.every(item=>item.method==="GET"));
  assert.ok(seen[0].url.endsWith("/api/v5/trade/order?instId=BTC-USDT-SWAP&clOrdId=LiveOrder0001"));
  assert.ok(seen[1].url.endsWith("/api/v5/trade/order-algo?algoClOrdId=LiveProtect0001"));
  assert.throws(()=>client.getOrderByClientId("DOGE-USDT-SWAP","LiveOrder0001"),/INVALID_LIVE_ORDER_LOOKUP/);
  assert.throws(()=>client.getAlgoOrderByClientId("bad id"),/INVALID_LIVE_ALGO_LOOKUP/);
});


test("Live read-only client exposes only supported isolated leverage GET lookups", async () => {
  const seen=[];
  const client=createOkxLiveReadOnlyClient({mode:"live",readOnly:true,signer,fetchImpl:async(url,init)=>{seen.push({url:String(url),method:init.method});return jsonResponse([]);}});
  const result=await client.getLeverageInfo("BTC-USDT-SWAP");
  assert.equal(result.source,"OKX_LIVE_PRIVATE_READ");
  assert.equal(seen.length,1);
  assert.equal(seen[0].method,"GET");
  assert.ok(seen[0].url.endsWith("/api/v5/account/leverage-info?instId=BTC-USDT-SWAP&mgnMode=isolated"));
  assert.throws(()=>client.getLeverageInfo("DOGE-USDT-SWAP"),/INVALID_LIVE_LEVERAGE_LOOKUP/);
});


test("Live read-only client exposes only bounded fills and funding history GETs", async () => {
  const seen=[];
  const client=createOkxLiveReadOnlyClient({mode:"live",readOnly:true,signer,fetchImpl:async(url,init)=>{seen.push({url:String(url),method:init.method});return jsonResponse([]);}});
  const fills=await client.getFillsHistory({instId:"BTC-USDT-SWAP",after:"123456",limit:50});
  const funding=await client.getFundingBillsHistory({instId:"ETH-USDT-SWAP",limit:100});
  assert.equal(fills.source,"OKX_LIVE_PRIVATE_READ"); assert.equal(funding.source,"OKX_LIVE_PRIVATE_READ");
  assert.equal(seen.length,2); assert.ok(seen.every(x=>x.method==="GET"));
  assert.ok(seen[0].url.endsWith("/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&after=123456&limit=50"));
  assert.ok(seen[1].url.endsWith("/api/v5/account/bills-archive?instType=SWAP&instId=ETH-USDT-SWAP&ccy=USDT&mgnMode=isolated&type=8&limit=100"));
  assert.throws(()=>client.getFillsHistory({instId:"DOGE-USDT-SWAP"}),/INVALID_LIVE_FILLS_HISTORY_QUERY/);
  assert.throws(()=>client.getFundingBillsHistory({instId:"BTC-USDT-SWAP",after:"not-a-cursor"}),/INVALID_LIVE_FUNDING_HISTORY_QUERY/);
});


test("Live read-only client fetches pending SWAP orders only with GET",async()=>{
 const seen=[];const client=createOkxLiveReadOnlyClient({mode:"live",readOnly:true,signer,fetchImpl:async(url,init)=>{seen.push({url:String(url),method:init.method});return jsonResponse([]);}});
 const result=await client.getPendingOrders();assert.equal(result.source,"OKX_LIVE_PRIVATE_READ");assert.deepEqual(seen,[{url:"https://openapi.okx.com/api/v5/trade/orders-pending?instType=SWAP",method:"GET"}]);
});
