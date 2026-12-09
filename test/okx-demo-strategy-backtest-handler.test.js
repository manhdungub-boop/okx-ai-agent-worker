import test from "node:test";
import assert from "node:assert/strict";
import { handleOkxDemoStrategyBacktestRequest } from "../src/okx-demo-strategy-backtest-handler.js";

const now=1800000000000;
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
function publicClient(){
 return {
  async getCandles(instrumentId,bar,limit){
   assert.equal(instrumentId,"BTC-USDT-SWAP");assert.equal(bar,"5m");assert.equal(limit,300);
   return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId,bar,data:candleRows(300,300)};
  },
  async getHistoryCandles(instrumentId,bar,limit,after){
   assert.equal(instrumentId,"BTC-USDT-SWAP");assert.equal(bar,"5m");assert.equal(limit,100);
   assert.match(after,/^\\d{13}$/);
   return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId,bar,
    data:candleRows(after===String(now-300*300000)?200:100,100)};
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

test("reviewer strategy backtest uses bounded trusted history and returns metrics only",async()=>{
 let dataCalls=0;
 const response=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP"),
  {authenticateRequest:async()=>({subject:"reviewer",roles:["reviewer"]}),clock:()=>now,
   publicClientFactory:()=>{dataCalls++;return publicClient();}}
 );
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const body=await response.json();
 assert.equal(body.mode,"demo");
 assert.equal(body.readOnly,true);
 assert.equal(body.ordersSubmitted,false);
 assert.equal(body.proposalCreated,false);
 assert.equal(body.instrumentId,"BTC-USDT-SWAP");
 assert.equal(body.candleCount,500);
 assert.equal(body.historyPages,3);
 assert.equal(body.source,"OKX_PUBLIC_CLOSED_CANDLE_BACKTEST");
 assert.equal(typeof body.researchGate.passed,"boolean");
 assert.equal(body.inSample.trades,undefined);
 assert.equal(body.outOfSample.trades,undefined);
 assert.equal(dataCalls,1);
});

test("strategy backtest accepts UTM attribution but rejects unknown query parameters",async()=>{
 let dataCalls=0;
 const authenticateRequest=async()=>({subject:"reviewer",roles:["reviewer"]});
 const accepted=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP&utm_source=chatgpt.com"),
  {authenticateRequest,clock:()=>now,
   publicClientFactory:()=>{dataCalls++;return publicClient();}}
 );
 assert.equal(accepted.status,200,JSON.stringify(await accepted.clone().json()));
 assert.equal((await accepted.json()).instrumentId,"BTC-USDT-SWAP");
 for(const url of [
  "https://preview.invalid/api/demo/strategy/backtest?instrumentId=DOGE-USDT-SWAP",
  "https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP&limit=300"
 ]){
  const response=await handleOkxDemoStrategyBacktestRequest(new Request(url),{
   authenticateRequest,clock:()=>now,
   publicClientFactory:()=>{dataCalls++;return publicClient();}
  });
  assert.equal(response.status,400);
  assert.deepEqual(await response.json(),{error:"INVALID_STRATEGY_INSTRUMENT"});
 }
 assert.equal(dataCalls,1);
});

test("backtest failures expose only allowlisted diagnostic codes",async()=>{
 const response=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP"),
  {authenticateRequest:async()=>({subject:"reviewer",roles:["reviewer"]}),clock:()=>now,
   publicClientFactory:()=>({getCandles:async()=>{throw new Error("INSUFFICIENT_HISTORY_FOR_BACKTEST");},getHistoryCandles:async()=>[]})}
 );
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{
  error:"STRATEGY_BACKTEST_UNAVAILABLE",diagnostic:"INSUFFICIENT_HISTORY_FOR_BACKTEST"
 });
 const hidden=await handleOkxDemoStrategyBacktestRequest(
  new Request("https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP"),
  {authenticateRequest:async()=>({subject:"reviewer",roles:["reviewer"]}),clock:()=>now,
   publicClientFactory:()=>({getCandles:async()=>{throw new Error("secret-api-key-must-not-leak");},getHistoryCandles:async()=>[]})}
 );
 assert.deepEqual(await hidden.json(),{
  error:"STRATEGY_BACKTEST_UNAVAILABLE",diagnostic:"BACKTEST_HISTORY_LOADING_FAILED"
 });
});
