import test from "node:test";
import assert from "node:assert/strict";
import { handleOkxDemoStrategyBacktestRequest } from "../src/okx-demo-strategy-backtest-handler.js";

const now=1800000300000;
function candleRows(start,count){
 const rows=[];let prior=50000;
 for(let i=0;i<start;i++)prior=50000+i*0.03+150*Math.sin(i/12);
 for(let i=0;i<count;i++){
  const index=start+i,close=50000+index*0.03+150*Math.sin(index/12);
  const open=prior,high=Math.max(open,close)+25,low=Math.min(open,close)-25;
  const ts=now-(600-index)*300000;
  rows.push([String(ts),String(open),String(high),String(low),String(close),"100","1","1","1"]);
  prior=close;
 }
 return rows;
}
function publicClient(expectedInstrument="BTC-USDT-SWAP",fundingHours=[55+5/60,47+5/60,39+5/60,31+5/60,23+5/60,15+5/60,7+5/60]){
 let page=0;
 return {
  async getHistoryCandles(instrumentId,bar,limit,after){
   assert.equal(instrumentId,expectedInstrument);assert.equal(bar,"5m");assert.equal(limit,100);
   if(after!==undefined)assert.match(after,/^[0-9]{13}$/);
   const start=500-page*100;page++;
   return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId,bar,
    data:candleRows(start,100).reverse()};
  },
  async getInstrument(instrumentId){return {instrumentId,ctType:"linear",settleCcy:"USDT",baseCcy:"BTC",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1"};},
  async getFundingRateHistory(instrumentId,limit){
   assert.equal(instrumentId,expectedInstrument);assert.equal(limit,400);
   return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId,
    data:fundingHours.map(hours=>({instId:instrumentId,
     fundingTime:String(now-hours*3600000),realizedRate:"0.0001"}))};
  },
  async getHistoryMarkPriceCandles(instrumentId,bar,limit){
   assert.equal(instrumentId,expectedInstrument);assert.equal(bar,"1H");assert.equal(limit,100);
   const data=Array.from({length:100},(_,i)=>{const ts=now-5*60000-i*3600000;
    return [String(ts),"60000","61000","59000","60000","1"];});
   return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId,bar,data};
  }
 };
}

test("strategy backtest requires a reviewer before reading public market history",async()=>{
 let dataCalls=0;
 const response=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP"),
  {authenticateRequest:async()=>null,clock:()=>now,
   publicClientFactory:()=>{dataCalls++;return publicClient();}}
 );
 assert.equal(response.status,401);
 assert.deepEqual(await response.json(),{error:"REVIEWER_AUTHENTICATION_REQUIRED"});
 assert.equal(dataCalls,0);
});

test("reviewer strategy backtest accepts OKX-native instId and returns read-only metrics",async()=>{
 let dataCalls=0;
 const response=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instId=BTC-USDT-SWAP"),
  {authenticateRequest:async()=>({subject:"reviewer",roles:["reviewer"]}),clock:()=>now,
   publicClientFactory:()=>{dataCalls++;return publicClient();}}
 );
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.mode,"demo");
 assert.equal(body.readOnly,true);
 assert.equal(body.ordersSubmitted,false);
 assert.equal(body.proposalCreated,false);
 assert.equal(body.instrumentId,"BTC-USDT-SWAP");
 assert.equal(body.candleCount,600);
 assert.equal(body.historyPages,6);
 assert.equal(body.fundingEventsAvailable,7);
 assert.equal(body.fundingMarkCandlesAvailable,100);
 assert.equal(body.source,"OKX_PUBLIC_CLOSED_CANDLE_BACKTEST");
 assert.equal(typeof body.researchGate.passed,"boolean");
 assert.equal(body.inSample.trades,undefined);
 assert.equal(body.outOfSample.trades,undefined);
 assert.equal(dataCalls,1);
});

test("accepts a full 400-row funding page when timestamps cover the requested candle window",async()=>{
 const fundingHours=Array.from({length:400},(_,i)=>7+5/60+(399-i)*8);
 const response=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instId=BTC-USDT-SWAP"),
  {authenticateRequest:async()=>({subject:"reviewer",roles:["reviewer"]}),clock:()=>now,
   publicClientFactory:()=>publicClient("BTC-USDT-SWAP",fundingHours)}
 );
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.fundingEventsAvailable,400);
 assert.equal(body.ordersSubmitted,false);
});

test("rejects funding history that ends before the final candle close coverage boundary",async()=>{
 const fundingHours=[56+5/60,48+5/60,40+5/60,32+5/60,24+5/60,16+5/60,8+5/60];
 const response=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instId=BTC-USDT-SWAP"),
  {authenticateRequest:async()=>({subject:"reviewer",roles:["reviewer"]}),clock:()=>now,
   publicClientFactory:()=>publicClient("BTC-USDT-SWAP",fundingHours)}
 );
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"STRATEGY_BACKTEST_UNAVAILABLE",reason:"FUNDING_HISTORY_COVERAGE_INCOMPLETE"});
});

test("strategy backtest rejects unapproved instruments, duplicate aliases and extra query parameters",async()=>{
 let dataCalls=0;
 const authenticateRequest=async()=>({subject:"reviewer",roles:["reviewer"]});
 for(const url of [
  "https://preview.invalid/api/demo/strategy/backtest?instrumentId=DOGE-USDT-SWAP",
  "https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP&limit=300",
  "https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP&instId=BTC-USDT-SWAP"
 ]){
  const response=await handleOkxDemoStrategyBacktestRequest(new Request(url),{
   authenticateRequest,clock:()=>now,
   publicClientFactory:()=>{dataCalls++;return publicClient();}
  });
  assert.equal(response.status,400);
  assert.equal((await response.json()).error,"INVALID_STRATEGY_INSTRUMENT");
 }
 assert.equal(dataCalls,0);
});

test("backtest reports a safe failure code instead of hiding every cause",async()=>{
 const response=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instId=BTC-USDT-SWAP"),
  {authenticateRequest:async()=>({subject:"reviewer",roles:["reviewer"]}),clock:()=>now,
   publicClientFactory:()=>({
    async getHistoryCandles(){throw new Error("INSUFFICIENT_HISTORY_FOR_BACKTEST");}
   })}
 );
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{
  error:"STRATEGY_BACKTEST_UNAVAILABLE",reason:"INSUFFICIENT_HISTORY_FOR_BACKTEST"
 });
});


test("backtest preserves allowlisted OKX history transport and redirect diagnostics",async()=>{
 for(const reason of [
  "OKX_PUBLIC_NETWORK_CANDLES_ERROR",
  "OKX_PUBLIC_REDIRECT_REJECTED",
  "OKX_PUBLIC_REDIRECT_LIMIT"
 ]){
  const response=await handleOkxDemoStrategyBacktestRequest(
   new Request("https://preview.invalid/api/demo/strategy/backtest?instId=BTC-USDT-SWAP"),
   {authenticateRequest:async()=>({subject:"reviewer",roles:["reviewer"]}),clock:()=>now,
    publicClientFactory:()=>({
     async getHistoryCandles(){throw new Error(reason);}
    })}
  );
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:"STRATEGY_BACKTEST_UNAVAILABLE",reason});
 }
});
