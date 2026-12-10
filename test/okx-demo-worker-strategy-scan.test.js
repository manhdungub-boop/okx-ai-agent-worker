import test from "node:test";
import assert from "node:assert/strict";
import {runOkxDemoStrategyScan,handleOkxDemoStrategyScanRequest} from "../src/okx-demo-strategy-scan.js";

const now=1800000000000;
const ids=["BTC-USDT-SWAP","ETH-USDT-SWAP"];
function instrument(instId){return {instType:"SWAP",instId,settleCcy:"USDT",ctType:"linear",state:"live",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1",tickSz:"0.1"};}
function response(data){return new Response(JSON.stringify({code:"0",msg:"",data}),{status:200,headers:{"content-type":"application/json"}});}
function mockFetch(calls){
 return async(url,init)=>{
  calls.push({url:String(url),init});
  const u=new URL(url),id=u.searchParams.get("instId");
  if(u.pathname.endsWith("/public/instruments"))return response([instrument(id)]);
  if(u.pathname.endsWith("/market/ticker"))return response([{instId:id,last:"50000",bidPx:"49999",askPx:"50001",ts:String(now-1000)}]);
  if(u.pathname.endsWith("/public/mark-price"))return response([{instId:id,markPx:"50000",ts:String(now-1000)}]);
  if(u.pathname.endsWith("/public/funding-rate"))return response([{instId:id,fundingRate:"0.0001",nextFundingTime:String(now+3600000)}]);
  if(u.pathname.endsWith("/market/candles")){
   const rows=Array.from({length:50},(_,i)=>{
    const close=50000+i*10,ts=String(now-300000*(50-i));
    return [ts,String(close-5),String(close+10),String(close-10),String(close), "100","1","1","1"];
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


test("read-only strategy scan HTTP handler exposes only GET and returns no-store JSON",async()=>{
 const calls=[];
 const request=new Request("https://preview.example.test/api/demo/strategy/scan");
 const response=await handleOkxDemoStrategyScanRequest(request,mockFetch(calls),()=>now);
 assert.equal(response.status,200);
 assert.equal(response.headers.get("cache-control"),"no-store, max-age=0");
 const body=await response.json();
 assert.equal(body.ordersSubmitted,false);
 assert.equal(body.executionEnabled,false);
 assert.equal(body.results.length,2);
 assert.equal(await handleOkxDemoStrategyScanRequest(
  new Request("https://preview.example.test/api/demo/strategy/scan",{method:"POST"}),mockFetch([]),()=>now
 ),null);
 assert.equal(await handleOkxDemoStrategyScanRequest(
  new Request("https://preview.example.test/api/demo/other"),mockFetch([]),()=>now
 ),null);
});

test("read-only strategy scan HTTP handler hides upstream errors",async()=>{
 const response=await handleOkxDemoStrategyScanRequest(
  new Request("https://preview.example.test/api/demo/strategy/scan"),
  async()=>{throw new Error("upstream detail must not escape");},()=>now
 );
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{
  error:"STRATEGY_SCAN_UNAVAILABLE",
  diagnosticCode:"OKX_PUBLIC_FETCH_OR_SCAN_FAILED"
 });
});


test("scanner TypeErrors are not mislabeled as network failures", async () => {
 const responseWithNullInstrument = new Response(
  JSON.stringify({code:"0",msg:"",data:[null]}),
  {status:200,headers:{"content-type":"application/json"}}
 );
 const result = await handleOkxDemoStrategyScanRequest(
  new Request("https://preview.example.test/api/demo/strategy/scan"),
  async () => responseWithNullInstrument,
  () => now
 );
 assert.equal(result.status,503);
 assert.deepEqual(await result.json(),{
  error:"STRATEGY_SCAN_UNAVAILABLE",
  diagnosticCode:"OKX_PUBLIC_FETCH_OR_SCAN_FAILED"
 });
});
