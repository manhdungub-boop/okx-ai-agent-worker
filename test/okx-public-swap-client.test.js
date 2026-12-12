import test from "node:test";
import assert from "node:assert/strict";
import { createOkxPublicSwapClient } from "../src/okx-public-swap-client.js";

const instId = "BTC-USDT-SWAP";
const instrument = {
  instType: "SWAP", instId, settleCcy: "USDT", ctType: "linear", state: "live", baseCcy: "BTC",
  ctVal: "0.01", ctValCcy: "BTC", lotSz: "1", minSz: "1", tickSz: "0.1"
};
const ticker = { instId, last: "60000", bidPx: "59999", askPx: "60001", ts: "1800000000000" };
const mark = { instId, markPx: "60000", ts: "1800000000001" };
const funding = { instId, fundingRate: "0.0001", fundingTime: "1800000000000", nextFundingTime: "1800003600000" };
function response(data, { status = 200, code = "0", contentType = "application/json" } = {}) {
  return new Response(JSON.stringify({ code, msg: "", data }), { status, headers: { "content-type": contentType } });
}
function fakeFetch(url) {
  const path = new URL(url).pathname;
  if (path.endsWith("/public/instruments")) return response([instrument]);
  if (path.endsWith("/market/ticker")) return response([ticker]);
  if (path.endsWith("/public/mark-price")) return response([mark]);
  if (path.endsWith("/public/funding-rate")) return response([funding]);
  throw new Error("UNEXPECTED_ENDPOINT");
}

test("reads only allowlisted USDT linear SWAP public endpoints without credentials", async () => {
  const calls = [];
  const client = createOkxPublicSwapClient({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return fakeFetch(url);
  }});
  const snapshot = await client.getMarketSnapshot(instId);
  assert.equal(snapshot.instrumentId, instId);
  assert.equal(snapshot.contractValue, 0.01);
  assert.equal(snapshot.ctVal, "0.01");
  assert.equal(snapshot.ctValCcy, "BTC");
  assert.equal(snapshot.lotSz, "1");
  assert.equal(snapshot.minSz, "1");
  assert.equal(snapshot.tickSz, "0.1");
  assert.equal(snapshot.markPrice, 60000);
  assert.equal(snapshot.fundingRate, 0.0001);
  assert.equal(snapshot.nextFundingTime, 1800003600000);
  assert.equal(snapshot.marketDataTimestamp, 1800000000000);
  assert.equal(snapshot.authenticated, false);
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(new URL(call.url).origin, "https://openapi.okx.com");
    assert.equal(call.options.method, "GET");
    assert.equal(call.options.redirect, "manual");
    assert.equal("authorization" in call.options.headers, false);
    assert.equal("OK-ACCESS-KEY" in call.options.headers, false);
  }
});

test("falls back to the documented OKX global REST hostname after a network failure", async () => {
  const calls = [];
  const client = createOkxPublicSwapClient({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) throw new TypeError("network unavailable");
    return response([instrument]);
  }});
  const result = await client.getInstrument(instId);
  assert.equal(result.instrumentId, instId);
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[0].url).origin, "https://openapi.okx.com");
  assert.equal(new URL(calls[1].url).origin, "https://www.okx.com");
  for (const call of calls) {
    assert.equal(call.options.method, "GET");
    assert.equal(call.options.redirect, "manual");
    assert.equal("authorization" in call.options.headers, false);
  }
});

test("follows one same-path redirect only to an approved HTTPS OKX REST host", async () => {
  const calls = [];
  const client = createOkxPublicSwapClient({ fetchImpl: async (url, options) => {
    calls.push({ url: String(url), options });
    if (calls.length === 1) return new Response(null, {
      status: 307,
      headers: { location: "https://www.okx.com" + new URL(url).pathname + new URL(url).search }
    });
    return response([instrument]);
  }});
  const result = await client.getInstrument(instId);
  assert.equal(result.instrumentId, instId);
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[1].url).origin, "https://www.okx.com");
  assert.ok(calls.every(call => call.options.redirect === "manual"));
});

test("rejects external, changed-path, query-changed, and chained public API redirects without following rejected targets", async () => {
  const externalCalls = [];
  const external = createOkxPublicSwapClient({ fetchImpl: async (...args) => {
    externalCalls.push(args);
    return new Response(null, { status: 302, headers: { location: "https://attacker.example/collect" } });
  } });
  await assert.rejects(() => external.getInstrument(instId), /OKX_PUBLIC_REDIRECT_REJECTED/);
  assert.equal(externalCalls.length, 1);

  const changedPathCalls = [];
  const changedPath = createOkxPublicSwapClient({ fetchImpl: async (...args) => {
    changedPathCalls.push(args);
    return new Response(null, { status: 302, headers: { location: "https://www.okx.com/api/v5/trade/order" } });
  } });
  await assert.rejects(() => changedPath.getInstrument(instId), /OKX_PUBLIC_REDIRECT_REJECTED/);
  assert.equal(changedPathCalls.length, 1);

  const queryChangedCalls = [];
  const queryChanged = createOkxPublicSwapClient({ fetchImpl: async (...args) => {
    queryChangedCalls.push(args);
    return new Response(null, {
      status: 302,
      headers: { location: "https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=ETH-USDT-SWAP" }
    });
  } });
  await assert.rejects(() => queryChanged.getInstrument(instId), /OKX_PUBLIC_REDIRECT_REJECTED/);
  assert.equal(queryChangedCalls.length, 1);

  const chainedCalls = [];
  const chained = createOkxPublicSwapClient({ fetchImpl: async (...args) => {
    chainedCalls.push(args);
    return new Response(null, {
      status: 302,
      headers: { location: "https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=BTC-USDT-SWAP" }
    });
  } });
  await assert.rejects(() => chained.getInstrument(instId), /OKX_PUBLIC_REDIRECT_LIMIT/);
  assert.equal(chainedCalls.length, 2);
});

test("preserves endpoint-specific network diagnostics when the validated redirect fetch fails", async () => {
  const calls = [];
  const client = createOkxPublicSwapClient({ fetchImpl: async (url, options) => {
    calls.push({ url: String(url), options });
    if (calls.length === 1) return new Response(null, {
      status: 307,
      headers: { location: "https://www.okx.com" + new URL(url).pathname + new URL(url).search }
    });
    throw new TypeError("redirect target network unavailable");
  } });
  await assert.rejects(() => client.getInstrument(instId), /OKX_PUBLIC_NETWORK_INSTRUMENTS_ERROR/);
  assert.equal(calls.length, 2);
});

test("preserves endpoint network diagnostics when the response body stream fails", async () => {
  const client = createOkxPublicSwapClient({ fetchImpl: async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(new TypeError("upstream body stream disconnected"));
      }
    });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  } });
  await assert.rejects(
    () => client.getInstrument(instId),
    /OKX_PUBLIC_NETWORK_INSTRUMENTS_ERROR/
  );
});

test("rejects instruments outside the explicit BTC/ETH USDT-SWAP allowlist", async () => {
  const client = createOkxPublicSwapClient({ fetchImpl: fakeFetch });
  await assert.rejects(() => client.getInstrument("BTC-USDT"), /INSTRUMENT_NOT_ALLOWED/);
});

test("rejects non-linear, non-USDT, or non-live contract metadata", async () => {
  const client = createOkxPublicSwapClient({ fetchImpl: async url => {
    const row = { ...instrument, ctType: "inverse" };
    return response([row]);
  }});
  await assert.rejects(() => client.getInstrument(instId), /OKX_INSTRUMENT_NOT_TRADABLE/);
});

test("rejects exchange API errors and unexpected content types", async () => {
  const apiError = createOkxPublicSwapClient({ fetchImpl: async () => response([], { code: "50000" }) });
  await assert.rejects(() => apiError.getInstrument(instId), /OKX_PUBLIC_API_ERROR/);
  const badType = createOkxPublicSwapClient({ fetchImpl: async () => response([instrument], { contentType: "text/html" }) });
  await assert.rejects(() => badType.getInstrument(instId), /OKX_PUBLIC_CONTENT_TYPE_INVALID/);
});

test("rejects missing ticker, mark, or funding data", async () => {
  const client = createOkxPublicSwapClient({ fetchImpl: async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/public/instruments")) return response([instrument]);
    if (path.endsWith("/market/ticker")) return response([]);
    if (path.endsWith("/public/mark-price")) return response([mark]);
    return response([funding]);
  }});
  await assert.rejects(() => client.getMarketSnapshot(instId), /OKX_MARKET_DATA_MISSING/);
});


test("reads validated closed-candle payloads for the allowlisted SWAP instruments",async()=>{
 const rows=Array.from({length:40},(_,i)=>{
  const close=50000+i,ts=String(1800000000000-(39-i)*300000);
  return [ts,String(close-2),String(close+5),String(close-5),String(close),"10","1","1","1"];
 });
 const client=createOkxPublicSwapClient({fetchImpl:async url=>{
  assert.match(url,/\/api\/v5\/market\/candles\?/);
  assert.match(url,/instId=BTC-USDT-SWAP/);
  assert.match(url,/bar=5m/);
  return response(rows);
 }});
 const result=await client.getCandles(instId,"5m",100);
 assert.equal(result.code,"0");
 assert.equal(result.source,"OKX_PUBLIC_REST");
 assert.equal(result.authenticated,false);
 assert.equal(result.instrumentId,instId);
 assert.equal(result.data.length,40);
});

test("rejects malformed SWAP candle timestamps and invalid candle limits",async()=>{
 const client=createOkxPublicSwapClient({fetchImpl:async()=>response(
  Array.from({length:30},()=>["bad","50000","50010","49990","50000","1","1","1","1"])
 )});
 await assert.rejects(()=>client.getCandles(instId,"5m",100),/OKX_CANDLE_ROW_INVALID/);
 await assert.rejects(()=>client.getCandles(instId,"5m",20),/INVALID_CANDLE_QUERY/);
});


test("reads validated public order-book depth for allowlisted SWAP contracts without credentials", async () => {
  const calls = [];
  const client = createOkxPublicSwapClient({ fetchImpl: async (url, options) => {
    calls.push({ url: String(url), options });
    return response([{
      instId, ts: "1800000000000", seqId: 123,
      bids: [["59999", "2.5", "0", "3"], ["59998", "1.2", "0", "2"]],
      asks: [["60001", "1.5", "0", "2"], ["60002", "0.8", "0", "1"]]
    }]);
  }});
  const book = await client.getOrderBook(instId, 20);
  assert.equal(book.instrumentId, instId);
  assert.equal(book.source, "OKX_PUBLIC_REST");
  assert.equal(book.authenticated, false);
  assert.equal(book.timestamp, 1800000000000);
  assert.equal(book.sequenceId, 123);
  assert.equal(book.bids[0].price, "59999");
  assert.equal(book.asks[0].price, "60001");
  assert.equal(new URL(calls[0].url).pathname, "/api/v5/market/books");
  assert.equal(new URL(calls[0].url).searchParams.get("sz"), "20");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal("authorization" in calls[0].options.headers, false);
  assert.equal("OK-ACCESS-KEY" in calls[0].options.headers, false);
});

test("fails closed on crossed, unsorted, malformed, or excessive order-book depth", async () => {
  const crossed = createOkxPublicSwapClient({ fetchImpl: async () => response([{
    instId, ts: "1800000000000",
    bids: [["60002", "1", "0", "1"]], asks: [["60001", "1", "0", "1"]]
  }]) });
  await assert.rejects(() => crossed.getOrderBook(instId), /OKX_ORDER_BOOK_CROSSED/);

  const unsorted = createOkxPublicSwapClient({ fetchImpl: async () => response([{
    instId, ts: "1800000000000",
    bids: [["59998", "1", "0", "1"], ["59999", "1", "0", "1"]],
    asks: [["60001", "1", "0", "1"]]
  }]) });
  await assert.rejects(() => unsorted.getOrderBook(instId), /OKX_ORDER_BOOK_BID_ORDER_INVALID/);

  const unsafeCount = createOkxPublicSwapClient({ fetchImpl: async () => response([{
    instId, ts: "1800000000000",
    bids: [["59999", "1", "0", "9007199254740992"]],
    asks: [["60001", "1", "0", "1"]]
  }]) });
  await assert.rejects(() => unsafeCount.getOrderBook(instId), /OKX_ORDER_BOOK_INVALID/);

  const malformed = createOkxPublicSwapClient({ fetchImpl: async () => response([{
    instId, ts: "bad", bids: [["59999", "1", "0", "1"]], asks: [["60001", "1", "0", "1"]]
  }]) });
  await assert.rejects(() => malformed.getOrderBook(instId), /OKX_ORDER_BOOK_INVALID/);

  const valid = createOkxPublicSwapClient({ fetchImpl: fakeFetch });
  await assert.rejects(() => valid.getOrderBook("BTC-USDT"), /INSTRUMENT_NOT_ALLOWED/);
  await assert.rejects(() => valid.getOrderBook(instId, 51), /INVALID_ORDER_BOOK_DEPTH/);
});

test("reads only isolated public position tiers for allowlisted USDT SWAP families",async()=>{
 const calls=[];
 const rows=[{uly:"BTC-USDT",tier:"1",minSz:"0",maxSz:"100",mmr:"0.005",imr:"0.01",maxLever:"100"}];
 const client=createOkxPublicSwapClient({fetchImpl:async(url,options)=>{
  calls.push({url:String(url),options});
  return response(rows);
 }});
 const result=await client.getPositionTiers(instId);
 assert.equal(result.source,"OKX_PUBLIC_REST");
 assert.equal(result.readOnly,true);
 assert.equal(result.authenticated,false);
 assert.equal(result.tdMode,"isolated");
 assert.equal(result.data[0].mmr,"0.005");
 assert.match(calls[0].url,/\/api\/v5\/public\/position-tiers\?/);
 assert.match(calls[0].url,/tdMode=isolated/);
 assert.match(calls[0].url,/uly=BTC-USDT/);
 assert.equal(calls[0].options.method,"GET");
 assert.equal("OK-ACCESS-KEY" in calls[0].options.headers,false);
});

test("rejects incomplete or malformed public position tier metadata",async()=>{
 const client=createOkxPublicSwapClient({fetchImpl:async()=>response([
  {uly:"BTC-USDT",tier:"1",minSz:"0",maxSz:"100",mmr:"invalid",imr:"0.01",maxLever:"100"}
 ])});
 await assert.rejects(()=>client.getPositionTiers(instId),/OKX_POSITION_TIERS_INVALID/);
});


test("reads validated older 5m history candles using an opaque timestamp cursor",async()=>{
 const rows=Array.from({length:30},(_,i)=>{
  const close=50000+i,ts=String(1800000000000-(100+i)*300000);
  return [ts,String(close-2),String(close+5),String(close-5),String(close),"10","1","1","1"];
 });
 const calls=[];
 const client=createOkxPublicSwapClient({fetchImpl:async(url,options)=>{
  calls.push({url:String(url),options});
  return response(rows);
 }});
 const result=await client.getHistoryCandles(instId,"5m",30,"1799990000000");
 assert.equal(result.source,"OKX_PUBLIC_REST");
 assert.equal(result.instrumentId,instId);
 assert.equal(result.data.length,30);
 assert.match(calls[0].url,/\/api\/v5\/market\/history-candles\?/);
 assert.match(calls[0].url,/after=1799990000000/);
 assert.equal(calls[0].options.method,"GET");
});

test("rejects invalid history candle pagination parameters",async()=>{
 const client=createOkxPublicSwapClient({fetchImpl:async()=>response([])});
 await assert.rejects(()=>client.getHistoryCandles(instId,"1m",30),/INVALID_HISTORY_CANDLE_QUERY/);
 await assert.rejects(()=>client.getHistoryCandles(instId,"5m",301),/INVALID_HISTORY_CANDLE_QUERY/);
 await assert.rejects(()=>client.getHistoryCandles(instId,"5m",30,"bad"),/INVALID_HISTORY_CANDLE_QUERY/);
});


test("paginates recent 5m candles with OKX after cursor and enforces older timestamps",async()=>{
 const cursor="1799990000000";
 const rows=Array.from({length:30},(_,i)=>{
  const close=50000+i,ts=String(Number(cursor)-((30-i)*300000));
  return [ts,String(close-2),String(close+5),String(close-5),String(close),"10","1","1","1"];
 });
 const calls=[];
 const client=createOkxPublicSwapClient({fetchImpl:async(url,options)=>{
  calls.push({url:String(url),options});
  return response(rows);
 }});
 const result=await client.getCandles(instId,"5m",30,cursor);
 assert.equal(result.data.length,30);
 assert.match(calls[0].url,/\/api\/v5\/market\/candles\?/);
 assert.match(calls[0].url,/after=1799990000000/);
 assert.equal(calls[0].options.method,"GET");
 await assert.rejects(()=>client.getCandles(instId,"5m",30,"bad"),/INVALID_CANDLE_QUERY/);
});

test("rejects recent candle cursor pages containing non-older records",async()=>{
 const cursor="1799990000000";
 const rows=Array.from({length:30},(_,i)=>{
  const close=50000+i,ts=String(Number(cursor)+((i+1)*300000));
  return [ts,String(close-2),String(close+5),String(close-5),String(close),"10","1","1","1"];
 });
 const client=createOkxPublicSwapClient({fetchImpl:async()=>response(rows)});
 await assert.rejects(()=>client.getCandles(instId,"5m",30,cursor),/OKX_CANDLE_CURSOR_NOT_OLDER/);
});


test("accepts a response exactly at 256 KiB and cancels one byte over the ceiling", async () => {
 const limit = 256 * 1024;
 const prefix = JSON.stringify({code:"0",data:[]});
 const exactBody = prefix + " ".repeat(limit - new TextEncoder().encode(prefix).byteLength);
 const exactLimit = createOkxPublicSwapClient({ fetchImpl: async () => new Response(
  exactBody,
  {status:200,headers:{"content-type":"application/json"}}
 )});
 assert.equal(new TextEncoder().encode(exactBody).byteLength, limit);
 await assert.rejects(() => exactLimit.getInstrument(instId), /OKX_INSTRUMENT_NOT_TRADABLE/);

 const bytes = new Uint8Array(limit + 1);
 const prefixBytes = new TextEncoder().encode(prefix);
 bytes.set(prefixBytes);
 bytes.fill(32, prefixBytes.length);
 let offset = 0, cancelled = false;
 const body = new ReadableStream({
  pull(controller) {
   const end = Math.min(offset + 128 * 1024, bytes.length);
   controller.enqueue(bytes.slice(offset, end));
   offset = end;
  },
  cancel() { cancelled = true; }
 }, {highWaterMark:0});
 const overLimit = createOkxPublicSwapClient({ fetchImpl: async () => new Response(body, {
  status:200,headers:{"content-type":"application/json"}
 })});
 await assert.rejects(() => overLimit.getInstrument(instId), /OKX_PUBLIC_RESPONSE_TOO_LARGE/);
 assert.equal(cancelled, true);
});

test("applies the request timeout while consuming the response body",async()=>{
 const client=createOkxPublicSwapClient({timeoutMs:100,fetchImpl:async()=>{
  return new Response(new ReadableStream({pull(){return new Promise(()=>{});}}),
   {status:200,headers:{"content-type":"application/json"}});
 }});
 await assert.rejects(()=>client.getInstrument(instId),/OKX_PUBLIC_REQUEST_TIMEOUT/);
});


test("reads history candles with the OKX 100-row pagination cap and fixed 5m timeframe",async()=>{
 const rows=Array.from({length:100},(_,i)=>{
  const close=60000+i,ts=String(1800000000000-i*300000);
  return [ts,String(close-2),String(close+5),String(close-5),String(close),"10","1","1","1"];
 });
 let requested;
 const client=createOkxPublicSwapClient({fetchImpl:async url=>{
  requested=new URL(url);
  return response(rows);
 }});
 const result=await client.getHistoryCandles(instId,"5m",100,String(1800000000000));
 assert.equal(requested.pathname,"/api/v5/market/history-candles");
 assert.equal(requested.searchParams.get("instId"),instId);
 assert.equal(requested.searchParams.get("bar"),"5m");
 assert.equal(requested.searchParams.get("limit"),"100");
 assert.equal(requested.searchParams.get("after"),String(1800000000000));
 assert.equal(result.data.length,100);
 assert.equal(result.source,"OKX_PUBLIC_REST");
 assert.equal(result.authenticated,false);
});

test("rejects history candle pagination outside the OKX limit and malformed rows",async()=>{
 const client=createOkxPublicSwapClient({fetchImpl:async()=>response([])});
 await assert.rejects(()=>client.getHistoryCandles(instId,"5m",101),/INVALID_HISTORY_CANDLE_QUERY/);
 await assert.rejects(()=>client.getHistoryCandles(instId,"1m",100),/INVALID_HISTORY_CANDLE_QUERY/);
 const malformed=createOkxPublicSwapClient({fetchImpl:async()=>response([["bad-ts","1","2","0","1","1","1","1","1"]])});
 await assert.rejects(()=>malformed.getHistoryCandles(instId,"5m",100),/OKX_HISTORY_CANDLE_ROW_INVALID/);
});


test("classifies history-candle network and body-stream failures as candle diagnostics",async()=>{
 const network=createOkxPublicSwapClient({fetchImpl:async()=>{throw new TypeError("network unavailable");}});
 await assert.rejects(()=>network.getHistoryCandles(instId,"5m",100),/OKX_PUBLIC_NETWORK_CANDLES_ERROR/);
 const bodyStream=createOkxPublicSwapClient({fetchImpl:async()=>{
  const body=new ReadableStream({start(controller){controller.error(new TypeError("history body disconnected"));}});
  return new Response(body,{status:200,headers:{"content-type":"application/json"}});
 }});
 await assert.rejects(()=>bodyStream.getHistoryCandles(instId,"5m",100),/OKX_PUBLIC_NETWORK_CANDLES_ERROR/);
});


test("reads realized funding history and completed historical mark-price candles with bounded public GETs",async()=>{
 const fundingRows=[{instId,fundingTime:"1800000000000",realizedRate:"0.0001",fundingRate:"0.0002"}];
 const markRows=[["1800000000000","60000","60100","59900","60050","1"]];
 const calls=[];
 const client=createOkxPublicSwapClient({fetchImpl:async(url,options)=>{
  calls.push({url:String(url),options});
  const path=new URL(url).pathname;
  if(path.endsWith("/public/funding-rate-history"))return response(fundingRows);
  if(path.endsWith("/market/history-mark-price-candles"))return response(markRows);
  throw new Error("UNEXPECTED_ENDPOINT");
 }});
 const funding=await client.getFundingRateHistory(instId,400);
 const marks=await client.getHistoryMarkPriceCandles(instId,"1H",100);
 assert.equal(funding.data[0].realizedRate,"0.0001");
 assert.equal(funding.data[0].fundingRate,"0.0002");
 assert.equal(funding.authenticated,false);
 assert.equal(marks.bar,"1H");
 assert.equal(marks.data[0][5],"1");
 assert.equal(marks.authenticated,false);
 assert.equal(calls.length,2);
 assert.match(calls[0].url,/funding-rate-history\?instId=BTC-USDT-SWAP&limit=400/);
 assert.match(calls[1].url,/history-mark-price-candles\?instId=BTC-USDT-SWAP&bar=1H&limit=100/);
 assert.ok(calls.every(x=>x.options.method==="GET"&&x.options.redirect==="manual"));
});

test("rejects malformed funding history, mark candles and over-limit history requests",async()=>{
 const malformedFunding=createOkxPublicSwapClient({fetchImpl:async()=>response([
  {instId,fundingTime:"1800000000000",realizedRate:"",fundingRate:"0.1"}
 ])});
 await assert.rejects(()=>malformedFunding.getFundingRateHistory(instId),/OKX_FUNDING_HISTORY_ROW_INVALID/);
 const malformedMark=createOkxPublicSwapClient({fetchImpl:async()=>response([
  ["1800000000000","0","1","0","1","1"]
 ])});
 await assert.rejects(()=>malformedMark.getHistoryMarkPriceCandles(instId),/OKX_MARK_PRICE_HISTORY_ROW_INVALID/);
 const client=createOkxPublicSwapClient({fetchImpl:async()=>response([])});
 await assert.rejects(()=>client.getFundingRateHistory(instId,401),/INVALID_FUNDING_HISTORY_QUERY/);
 await assert.rejects(()=>client.getHistoryMarkPriceCandles(instId,"5m",100),/INVALID_MARK_PRICE_HISTORY_QUERY/);
});
