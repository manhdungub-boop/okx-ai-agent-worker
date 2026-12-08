import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoWorkerAccountClient } from "../src/okx-demo-worker-account-client.js";

function response(data, { code = "0", contentType = "application/json" } = {}) {
  return new Response(JSON.stringify({ code, data }), {
    status: 200, headers: { "content-type": contentType }
  });
}
function createClient(fetchImpl) {
  const calls = [];
  const signer = {
    mode: "demo", readOnly: true,
    async signGet(path) {
      calls.push(path);
      return Object.freeze({ "x-simulated-trading": "1", "OK-ACCESS-SIGN": "test-signature" });
    }
  };
  return {
    calls,
    client: createOkxDemoWorkerAccountClient({
      mode: "demo", readOnly: true, signer, fetchImpl, timeoutMs: 1000
    })
  };
}

test("Workers account client reads only Demo balance and account-position-risk endpoints", async () => {
  const { calls, client } = createClient(async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers["x-simulated-trading"], "1");
    if (url.endsWith("/api/v5/account/balance")) {
      return response([{ details: [{ ccy: "USDT", cashBal: "50", uTime: "1800000000000" }] }]);
    }
    return response([{ ts: "1800000000000", balData: [{ ccy: "USDT", eq: "50" }], posData: [] }]);
  });

  const balance = await client.getBalance();
  const risk = await client.getAccountPositionRisk();
  assert.equal(balance.source, "OKX_DEMO_PRIVATE_REST");
  assert.equal(balance.mode, "demo");
  assert.equal(balance.readOnly, true);
  assert.equal(balance.data[0].details[0].cashBal, "50");
  assert.equal(risk.data[0].balData[0].eq, "50");
  assert.deepEqual(calls, [
    "/api/v5/account/balance",
    "/api/v5/account/account-position-risk?instType=SWAP"
  ]);
  assert.equal(typeof client.placeOrder, "undefined");
  assert.equal(typeof client.cancelOrder, "undefined");
});


test("Workers client exposes fixed read-only risk, order and attached-algo reconciliation calls",async()=>{
 const {calls,client}=createClient(async url=>{
  const parsed=new URL(url);
  if(parsed.pathname.endsWith("/account/positions")) return response([{instType:"SWAP",instId:"BTC-USDT-SWAP",pos:"0"}]);
  if(parsed.pathname.endsWith("/account/config")) return response([{acctLv:"2",posMode:"net_mode"}]);
  if(parsed.pathname.endsWith("/account/leverage-info")) return response([{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"2"}]);
  if(parsed.pathname.endsWith("/trade/order")) return response([{instId:"BTC-USDT-SWAP",clOrdId:"demoOrder0001",ordId:"order-1",state:"live",accFillSz:"0",sz:"1"}]);
  if(parsed.pathname.endsWith("/trade/order-algo")) return response([{instId:"BTC-USDT-SWAP",algoClOrdId:"demoProtect0001",state:"effective"}]);
  throw new Error("UNEXPECTED_ENDPOINT");
 });
 assert.equal((await client.getPositions()).data[0].instId,"BTC-USDT-SWAP");
 assert.equal((await client.getAccountConfig()).data[0].posMode,"net_mode");
 assert.equal((await client.getLeverageInfo("BTC-USDT-SWAP")).data[0].lever,"2");
 assert.equal((await client.getOrderByClientId("BTC-USDT-SWAP","demoOrder0001")).data[0].ordId,"order-1");
 assert.equal((await client.getAlgoOrderByClientId("demoProtect0001")).data[0].state,"effective");
 assert.deepEqual(calls,[
  "/api/v5/account/positions?instType=SWAP&instId=BTC-USDT-SWAP,ETH-USDT-SWAP",
  "/api/v5/account/config",
  "/api/v5/account/leverage-info?instId=BTC-USDT-SWAP&mgnMode=isolated",
  "/api/v5/trade/order?instId=BTC-USDT-SWAP&clOrdId=demoOrder0001",
  "/api/v5/trade/order-algo?algoClOrdId=demoProtect0001"
 ]);
 assert.equal(typeof client.placeOrder,"undefined");
 assert.equal(typeof client.cancelOrder,"undefined");
});


test("Workers account client imports validated Demo fills and funding history through fixed GET endpoints",async()=>{
 const {calls,client}=createClient(async url=>{
  const parsed=new URL(url);
  if(parsed.pathname==="/api/v5/trade/fills-history")return response([{
   instType:"SWAP",instId:"BTC-USDT-SWAP",ordId:"123456789",clOrdId:"demoOrder0001",
   billId:"9001",tradeId:"trade-1",fillSz:"1",fillPx:"50000",side:"sell",fillTime:"1800000000000",fillPnl:"-1.25",
   fee:"-0.05",feeCcy:"USDT",posSide:"net",subType:"1"
  }]);
  if(parsed.pathname==="/api/v5/account/bills-archive")return response([{
   instType:"SWAP",instId:"ETH-USDT-SWAP",billId:"8001",type:"8",ccy:"USDT",
   mgnMode:"isolated",subType:"173",ts:"1800000000000",balChg:"-0.02",pnl:"-0.02"
  }]);
  throw new Error("UNEXPECTED_HISTORY_ENDPOINT");
 });
 const fills=await client.getFillsHistory({instId:"BTC-USDT-SWAP",ordId:"123456789",after:"9002",limit:100});
 const funding=await client.getFundingBillsHistory({instId:"ETH-USDT-SWAP",after:"8002",limit:50});
 assert.equal(fills.source,"OKX_DEMO_PRIVATE_REST");
 assert.equal(fills.readOnly,true);
 assert.equal(fills.data[0].billId,"9001");
 assert.equal(fills.data[0].ordId,"123456789");
 assert.equal(fills.data[0].clOrdId,"demoOrder0001");
 assert.equal(funding.data[0].subType,"173");
 assert.deepEqual(calls,[
  "/api/v5/trade/fills-history?instType=SWAP&instId=BTC-USDT-SWAP&limit=100&ordId=123456789&after=9002",
  "/api/v5/account/bills-archive?instType=SWAP&instId=ETH-USDT-SWAP&ccy=USDT&mgnMode=isolated&ctType=linear&type=8&limit=50&after=8002"
 ]);
});


test("Demo fills history scopes records to an exact exchange order ID",async()=>{
 const {calls,client}=createClient(async url=>{
  const parsed=new URL(url);
  assert.equal(parsed.searchParams.get("ordId"),"123456789");
  return response([{
   instType:"SWAP",instId:"BTC-USDT-SWAP",ordId:"123456789",clOrdId:"demoOrder0001",
   billId:"9001",tradeId:"trade-1",fillSz:"1",fillPx:"50000",side:"sell",fillTime:"1800000000000",fillPnl:"0",
   fee:"-0.01",feeCcy:"USDT",posSide:"net",subType:"1"
  }]);
 });
 const result=await client.getFillsHistory({instId:"BTC-USDT-SWAP",ordId:"123456789"});
 assert.equal(result.data.length,1);
 assert.equal(calls.length,1);
 await assert.rejects(()=>client.getFillsHistory({instId:"BTC-USDT-SWAP",ordId:"bad"}),/INVALID_HISTORY_ORDER_ID/);
 const mismatch=createClient(async()=>response([{
  instType:"SWAP",instId:"BTC-USDT-SWAP",ordId:"987654321",clOrdId:"otherOrder",
  billId:"9002",tradeId:"trade-2",fillSz:"1",fillPx:"50000",side:"sell",fillTime:"1800000000000",fillPnl:"0",
  fee:"-0.01",feeCcy:"USDT",posSide:"net",subType:"1"
 }]));
 await assert.rejects(()=>mismatch.client.getFillsHistory({instId:"BTC-USDT-SWAP",ordId:"123456789"}),/OKX_DEMO_FILL_HISTORY_INVALID/);
});

test("Workers account client rejects malformed fills and funding history records",async()=>{
 const badFill=createClient(async()=>response([{
  instType:"SWAP",instId:"BTC-USDT-SWAP",ordId:"123456789",clOrdId:"demoOrder0001",
  billId:"bad",tradeId:"trade-1",fillTime:"1800000000000",fillPnl:"-1",
  fee:"-0.1",feeCcy:"USDT",posSide:"net",subType:"1"
 }]));
 await assert.rejects(()=>badFill.client.getFillsHistory({instId:"BTC-USDT-SWAP"}),/OKX_DEMO_FILL_HISTORY_INVALID/);
 const badFunding=createClient(async()=>response([{
  instType:"SWAP",instId:"BTC-USDT-SWAP",billId:"9001",type:"8",ccy:"USDT",
  mgnMode:"isolated",subType:"173",ts:"1800000000000",balChg:"0.02",pnl:"0.02"
 }]));
 await assert.rejects(()=>badFunding.client.getFundingBillsHistory({instId:"BTC-USDT-SWAP"}),/OKX_DEMO_FUNDING_SIGN_MISMATCH/);
 await assert.rejects(()=>badFill.client.getFillsHistory({instId:"BTC-USDT-SWAP",after:"bad"}),/INVALID_HISTORY_CURSOR/);
});

test("Workers account client rejects Live mode, invalid responses and non-JSON payloads", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  assert.throws(() => createOkxDemoWorkerAccountClient({
    mode: "live", readOnly: true, signer, fetchImpl: async () => response([])
  }), /DEMO_MODE_REQUIRED/);
  const bad = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer, fetchImpl: async () => response([], { code: "500" })
  });
  await assert.rejects(() => bad.getBalance(), /OKX_DEMO_API_ERROR/);
  const html = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => response([], { contentType: "text/html" })
  });
  await assert.rejects(() => html.getBalance(), /OKX_DEMO_CONTENT_TYPE_INVALID/);
  const malformed = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => new Response("{", { status: 200, headers: { "content-type": "application/json" } })
  });
  await assert.rejects(() => malformed.getBalance(), /OKX_DEMO_JSON_INVALID/);
});


test("Workers account client rejects oversized responses before parsing", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  const oversized = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json", "content-length": String(300 * 1024) }
    })
  });
  await assert.rejects(() => oversized.getBalance(), /OKX_DEMO_RESPONSE_TOO_LARGE/);
});

test("Workers account client aborts a stalled Demo request at its timeout", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  let observedSignal;
  const stalled = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer, timeoutMs: 100,
    fetchImpl: async (_url, init) => {
      observedSignal = init.signal;
      return new Promise(() => {});
    }
  });
  await assert.rejects(() => stalled.getBalance(), /OKX_DEMO_REQUEST_TIMEOUT/);
  assert.equal(observedSignal?.aborted, true);
});


test("Workers account client timeout remains active while consuming the response body", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  let observedSignal;
  const stalledBody = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer, timeoutMs: 100,
    fetchImpl: async (_url, init) => {
      observedSignal = init.signal;
      return {
        status: 200,
        ok: true,
        headers: { get(name) {
          if (name === "content-type") return "application/json";
          if (name === "content-length") return null;
          return null;
        } },
        arrayBuffer: () => new Promise(() => {})
      };
    }
  });
  await assert.rejects(() => stalledBody.getBalance(), /OKX_DEMO_REQUEST_TIMEOUT/);
  assert.equal(observedSignal?.aborted, true);
});


test("Workers account client enforces the byte limit when Content-Length is absent", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  const oversizedBytes = new TextEncoder().encode(" ".repeat(256 * 1024 + 1));
  const client = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      headers: { get(name) {
        if (name === "content-type") return "application/json";
        return null;
      } },
      arrayBuffer: async () => oversizedBytes.buffer
    })
  });
  await assert.rejects(() => client.getBalance(), /OKX_DEMO_RESPONSE_TOO_LARGE/);
});

test("Workers account client rejects throttled and server-error HTTP responses", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  for (const status of [429, 500, 502, 503]) {
    const client = createOkxDemoWorkerAccountClient({
      mode: "demo", readOnly: true, signer,
      fetchImpl: async () => new Response("{}", {
        status, headers: { "content-type": "application/json" }
      })
    });
    await assert.rejects(() => client.getBalance(), /OKX_DEMO_HTTP_ERROR/);
  }
});

test("Workers account client rejects structurally invalid Demo balance and risk payloads", async () => {
  const signer = { mode: "demo", readOnly: true, signGet: async () => ({}) };
  const invalidBalance = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => response([{ details: {} }])
  });
  await assert.rejects(() => invalidBalance.getBalance(), /OKX_DEMO_BALANCE_INVALID/);

  const invalidRisk = createOkxDemoWorkerAccountClient({
    mode: "demo", readOnly: true, signer,
    fetchImpl: async () => response([{ ts: "not-a-timestamp", balData: [], posData: [] }])
  });
  await assert.rejects(() => invalidRisk.getAccountPositionRisk(), /OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID/);
});


test("Demo account client reads child orders by exact exchange ordId", async () => {
  const { calls, client } = createClient(async url => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, "/api/v5/trade/order");
    assert.equal(parsed.searchParams.get("instId"), "BTC-USDT-SWAP");
    assert.equal(parsed.searchParams.get("ordId"), "123456789");
    return response([{
      instId: "BTC-USDT-SWAP", ordId: "123456789", clOrdId: "childOrder0001",
      state: "filled", accFillSz: "1", sz: "1", side: "sell", source: "7"
    }]);
  });
  const result = await client.getOrderById("BTC-USDT-SWAP", "123456789");
  assert.equal(result.data[0].source, "7");
  assert.equal(calls.length, 1);
  await assert.rejects(() => client.getOrderById("BTC-USDT-SWAP", "bad-id"), /INVALID_ORDER_ID_LOOKUP/);
  assert.equal(calls.length, 1);
});

test("Demo account client reads bounded attached-algo history by instrument, type, state and time", async () => {
  const { calls, client } = createClient(async url => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, "/api/v5/trade/orders-algo-history");
    assert.equal(parsed.searchParams.get("instType"), "SWAP");
    assert.equal(parsed.searchParams.get("instId"), "BTC-USDT-SWAP");
    assert.equal(parsed.searchParams.get("ordType"), "conditional");
    assert.equal(parsed.searchParams.get("state"), "effective");
    assert.equal(parsed.searchParams.get("after"), "1800000000000");
    assert.equal(parsed.searchParams.get("before"), "1800000005000");
    assert.equal(parsed.searchParams.get("limit"), "50");
    return response([{
      instId: "BTC-USDT-SWAP", ordType: "conditional", algoId: "123456789",
      algoClOrdId: "demoProtect0001", state: "effective", cTime: "1800000001000",
      uTime: "1800000002000", ordIdList: ["987654321"]
    }]);
  });
  const result = await client.getAlgoOrdersHistory({
    instId: "BTC-USDT-SWAP", ordType: "conditional", state: "effective",
    after: "1800000000000", before: "1800000005000", limit: 50
  });
  assert.equal(result.data[0].algoClOrdId, "demoProtect0001");
  assert.deepEqual(result.data[0].ordIdList, ["987654321"]);
  assert.equal(calls.length, 1);
});

test("Demo account client rejects malformed algo history filters and mismatched response rows", async () => {
  const { calls, client } = createClient(async () => response([{
    instId: "ETH-USDT-SWAP", ordType: "conditional", algoId: "123456789",
    algoClOrdId: "demoProtect0001", state: "effective", cTime: "1800000001000",
    uTime: "1800000002000", ordIdList: ["987654321"]
  }]));
  await assert.rejects(() => client.getAlgoOrdersHistory({ instId: "BTC-USDT-SWAP", state: "effective" }), /OKX_DEMO_ALGO_HISTORY_INVALID/);
  assert.equal(calls.length, 1);
  await assert.rejects(() => client.getAlgoOrdersHistory({ instId: "BTC-USDT-SWAP", state: "unknown" }), /INVALID_ALGO_HISTORY_STATE/);
  await assert.rejects(() => client.getAlgoOrdersHistory({ instId: "BTC-USDT-SWAP", state: "effective", after: "1" }), /INVALID_ALGO_HISTORY_TIMESTAMP/);
  await assert.rejects(() => client.getAlgoOrdersHistory({ instId: "BTC-USDT-SWAP", state: "effective", after: "1800000005000", before: "1800000000000" }), /INVALID_ALGO_HISTORY_RANGE/);
  assert.equal(calls.length, 1);
});


test("Demo fills history rejects missing or invalid execution size, price, and side",async()=>{
 const base={instType:"SWAP",instId:"BTC-USDT-SWAP",ordId:"123456789",clOrdId:"demoOrder0001",
  billId:"9001",tradeId:"trade-1",fillSz:"1",fillPx:"50000",side:"sell",fillTime:"1800000000000",
  fillPnl:"0",fee:"-0.01",feeCcy:"USDT",posSide:"long",subType:"5"};
 for (const patch of [{fillSz:undefined},{fillSz:"0"},{fillPx:"NaN"},{fillPx:"0"},{side:"close"}]) {
  const row={...base,...patch};
  if (patch.fillSz===undefined) delete row.fillSz;
  const invalid=createClient(async()=>response([row]));
  await assert.rejects(()=>invalid.client.getFillsHistory({instId:"BTC-USDT-SWAP",ordId:"123456789"}),/OKX_DEMO_FILL_HISTORY_INVALID/);
 }
});
