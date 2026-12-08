import test from "node:test";
import assert from "node:assert/strict";
import {runOkxDemoStrategyScan,handleOkxDemoStrategyScanRequest} from "../src/okx-demo-strategy-scan.js";

const now=1800000000000;
const ids=["BTC-USDT-SWAP","ETH-USDT-SWAP"];
function instrument(instId){return {instType:"SWAP",instId,settleCcy:"USDT",ctType:"linear",state:"live",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1",tickSz:"0.1"};}
function response(data){return new Response(JSON.stringify({code:"0",msg:"",data}),{status:200,headers:{"content-type":"application/json"}});}
const responseJson=response;
function mockFetch(calls){
 return async(url,init)=>{
  calls.push({url:String(url),init});
  const u=new URL(url),id=u.searchParams.get("instId");
  if(u.pathname.endsWith("/public/instruments"))return response([instrument(id)]);
  if(u.pathname.endsWith("/market/ticker"))return response([{instId:id,last:"50000",bidPx:"49999",askPx:"50001",ts:String(now-1000)}]);
  if(u.pathname.endsWith("/market/candles"))return response(Array.from({length:50},(_,i)=>{const close=50000+i*10;return [String(now-300000*(50-i)),String(close-5),String(close+10),String(close-10),String(close), "100","1","1","1"];}));
  if(u.pathname.endsWith("/public/mark-price"))return response([{instId:id,markPx:"50000",ts:String(now-1000)}]);
  if(u.pathname.endsWith("/public/funding-rate"))return response([{instId:id,fundingRate:"0.0001",nextFundingTime:String(now+3600000)}]);
  if(u.pathname.endsWith("/market/candles")){
   const rows=Array.from({length:50},(_,i)=>{
    const close=50000+i*10,ts=String(now-300000*(50-i));
    return [ts,String(close-5),String(close+10),String(close-10),String(close),"100","1","1","1"];
   });
   return response(rows);
  }
  throw new Error("UNEXPECTED_PUBLIC_ENDPOINT");
 };
}

test("public strategy scan works while Demo execution remains disabled and sends only GETs",async()=>{
 const calls=[];
 const result=await runOkxDemoStrategyScan(mockFetch(calls),()=>now);
 assert.equal(result.mode,"demo");
 assert.equal(result.readOnly,true);
 assert.equal(result.ordersSubmitted,false);
 assert.equal(result.executionEnabled,false);
 assert.equal(result.results.length,2);
 assert.deepEqual(result.results.map(x=>x.instrumentId),ids);
 assert.ok(calls.length>0);
 assert.ok(calls.every(x=>x.init.method==="GET"));
 assert.ok(calls.every(x=>!x.init.headers?.["OK-ACCESS-KEY"]));
});


test("read-only strategy scan HTTP handler exposes only GET, returns no-store JSON, and caches successful results",async()=>{
 const calls=[];
 const request=new Request("https://preview.example.test/api/demo/strategy/scan");
 const response=await handleOkxDemoStrategyScanRequest(request,mockFetch(calls),()=>now);
 assert.equal(response.status,200);
 assert.equal(response.headers.get("cache-control"),"no-store, max-age=0");
 const body=await response.json();
 assert.equal(body.ordersSubmitted,false);
 assert.equal(body.executionEnabled,false);
 assert.equal(body.results.length,2);
 const callCount=calls.length;
 const cached=await handleOkxDemoStrategyScanRequest(
  request,async()=>{throw new Error("cached scan must not call upstream");},()=>now+1000
 );
 assert.equal(cached.status,200);
 assert.equal(calls.length,callCount);
 assert.equal(await handleOkxDemoStrategyScanRequest(
  new Request("https://preview.example.test/api/demo/strategy/scan",{method:"POST"}),mockFetch([]),()=>now
 ),null);
 assert.equal(await handleOkxDemoStrategyScanRequest(
  new Request("https://preview.example.test/api/demo/other"),mockFetch([]),()=>now
 ),null);
});

test("read-only strategy scan handler hides upstream details and caches transient network failures",async()=>{
 let calls=0;
 const request=new Request("https://preview.example.test/api/demo/strategy/scan");
 const response=await handleOkxDemoStrategyScanRequest(
  request,async()=>{calls++;throw new Error("upstream detail must not escape");},()=>now+6000
 );
 assert.equal(response.status,503);
 const body=await response.json();
 assert.equal(body.error,"STRATEGY_SCAN_UNAVAILABLE");
 assert.match(body.reason,/^OKX_PUBLIC_FETCH_FAILED_[A-Z0-9_]+$/);
 assert.equal(response.headers.get("retry-after"),"2");
 const callCount=calls;
 const cached=await handleOkxDemoStrategyScanRequest(
  request,async()=>{calls++;throw new Error("cached failure must not call upstream");},()=>now+6500
 );
 assert.equal(cached.status,503);
 assert.equal(calls,callCount);
});

test("OKX public fetch stops after one 429 and respects Retry-After cooldown",async()=>{
 const originalFetch=globalThis.fetch;
 let calls=0;
 globalThis.fetch=async()=>{
  calls++;
  return new Response(JSON.stringify({code:"50011",msg:"rate limit",data:[]}),{
   status:429,headers:{"content-type":"application/json","retry-after":"12"}
  });
 };
 try {
  await assert.rejects(()=>runOkxDemoStrategyScan(undefined,()=>now),
   /OKX_PUBLIC_(?:HTTP_STATUS_429_.*_RETRY_AFTER_12|RATE_LIMIT_COOLDOWN_12_)/);
  assert.equal(calls,1,"queued market requests must fail closed during cooldown");
 } finally {
  globalThis.fetch=originalFetch;
 }
});

test("hyphenated OKX public endpoint preserves Retry-After cooldown after earlier requests succeed",async()=>{
 const request=new Request("https://preview.example.test/api/demo/strategy/scan");
 let calls=0;
 const response=await handleOkxDemoStrategyScanRequest(request,async(url)=>{
  calls++;
  const u=new URL(url);
  if(u.pathname.endsWith("/public/instruments"))return responseJson([{instType:"SWAP",instId:u.searchParams.get("instId"),settleCcy:"USDT",ctType:"linear",state:"live",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1",tickSz:"0.1"}]);
  if(u.pathname.endsWith("/market/ticker"))return responseJson([{instId:u.searchParams.get("instId"),last:"50000",bidPx:"49999",askPx:"50001",ts:String(now-1000)}]);
  if(u.pathname.endsWith("/public/mark-price"))return new Response(JSON.stringify({code:"50011",data:[]}),{status:429,headers:{"content-type":"application/json","retry-after":"12"}});
  throw new Error("UNEXPECTED_ENDPOINT");
 },()=>now+15000);
 assert.equal(response.status,503);
 const body=await response.json();
 assert.match(body.reason,/^OKX_PUBLIC_HTTP_STATUS_429_PUBLIC_MARK_PRICE_RETRY_AFTER_12$/);
 assert.equal(response.headers.get("retry-after"),"12");
 const count=calls;
 const cached=await handleOkxDemoStrategyScanRequest(request,async()=>{calls++;throw new Error("cooldown must suppress retry");},()=>now+16000);
 assert.equal(cached.status,503);
 assert.equal(calls,count);
});

test("hyphenated OKX public endpoint preserves Retry-After cooldown after earlier requests succeed",async()=>{
 const request=new Request("https://preview.example.test/api/demo/strategy/scan");
 let calls=0;
 const result=await handleOkxDemoStrategyScanRequest(request,async(url)=>{
  calls++;
  const u=new URL(url),id=u.searchParams.get("instId");
  if(u.pathname.endsWith("/public/instruments"))return response([instrument(id)]);
  if(u.pathname.endsWith("/market/ticker"))return response([{instId:id,last:"50000",bidPx:"49999",askPx:"50001",ts:String(now-1000)}]);
  if(u.pathname.endsWith("/public/mark-price"))return new Response(JSON.stringify({code:"50011",data:[]}),{status:429,headers:{"content-type":"application/json","retry-after":"12"}});
  throw new Error("UNEXPECTED_ENDPOINT");
 },()=>now+15000);
 assert.equal(result.status,503);
 const body=await result.json();
 assert.match(body.reason,/^OKX_PUBLIC_HTTP_STATUS_429_PUBLIC_MARK_PRICE_RETRY_AFTER_12$/);
 assert.equal(result.headers.get("retry-after"),"12");
 const count=calls;
 const cached=await handleOkxDemoStrategyScanRequest(request,async()=>{calls++;throw new Error("cooldown must suppress retry");},()=>now+16000);
 assert.equal(cached.status,503);
 assert.equal(calls,count);
});

test("OKX HTTP 429 is reported safely and honors server Retry-After cooldown",async()=>{
 let calls=0;
 const request=new Request("https://preview.example.test/api/demo/strategy/scan");
 const response=await handleOkxDemoStrategyScanRequest(
  request,async()=>{calls++;return new Response(JSON.stringify({code:"50011",msg:"rate limit",data:[]}),{
   status:429,headers:{"content-type":"application/json","retry-after":"12"}
  });},()=>now+9000
 );
 assert.equal(response.status,503);
 const body=await response.json();
 assert.equal(body.error,"STRATEGY_SCAN_UNAVAILABLE");
 assert.match(body.reason,/^OKX_PUBLIC_HTTP_STATUS_429_[A-Z0-9_]+$/);
 assert.equal(response.headers.get("retry-after"),"12");
 const callCount=calls;
 const cached=await handleOkxDemoStrategyScanRequest(
  request,async()=>{calls++;throw new Error("429 cooldown must not call upstream");},()=>now+10000
 );
 assert.equal(cached.status,503);
 assert.equal(calls,callCount);
});
