import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoStrategyScanner } from "../src/okx-demo-strategy-scanner.js";

const now=1800000000000;
function candles() {
 const rows=[];
 for(let i=0;i<100;i++){
  const close=50000+i*10,ts=now-300000*(100-i);
  rows.push([String(ts),String(close-5),String(close+10),String(close-10),String(close), "100", "1", "1", "1"]);
 }
 return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:"BTC-USDT-SWAP",bar:"5m",data:rows};
}
function market(instrumentId) {
 return {source:"OKX_PUBLIC_REST",authenticated:false,instrumentId,markPrice:50500,
  bidPrice:50499,askPrice:50501,fundingRate:0.0001,marketDataTimestamp:now-1000};
}

test("uses the backtest strategy and does not call an established uptrend a fresh crossover",async()=>{
 const calls=[];
 const client=createOkxDemoStrategyScanner({
  mode:"demo",clock:()=>now,
  publicClient:{
   async getCandles(instId,bar,limit){calls.push(["candles",instId,bar,limit]);return {...candles(),instrumentId:instId};},
   async getMarketSnapshot(instId){calls.push(["market",instId]);return market(instId);}
  }
 });
 const result=await client.scanAll();
 assert.equal(result.mode,"demo");
 assert.equal(result.readOnly,true);
 assert.equal(result.ordersSubmitted,false);
 assert.equal(result.executionEnabled,false);
 assert.equal(result.strategy,"EMA_CROSS_LONG_V1");
 assert.equal(result.results.length,2);
 assert.deepEqual(result.results.map(x=>x.instrumentId),["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
 assert.ok(result.results.every(x=>x.signal.signal==="OVERBOUGHT_RISK"));
 assert.ok(result.results.every(x=>x.signal.strategy==="EMA_CROSS_LONG_V1"));
 assert.ok(result.results.every(x=>x.signal.indicators.rsi14===100));
 assert.ok(result.results.every(x=>x.signal.signal!=="BULLISH_SETUP"));
 assert.equal(calls.filter(x=>x[0]==="candles").length,2);
 assert.equal(calls.filter(x=>x[0]==="market").length,2);
});

test("rejects stale market snapshots before returning strategy signals",async()=>{
 const scanner=createOkxDemoStrategyScanner({
  mode:"demo",clock:()=>now,
  publicClient:{
   async getCandles(instId,bar){return {...candles(),instrumentId:instId};},
   async getMarketSnapshot(instId){return {...market(instId),marketDataTimestamp:now-60000};}
  }
 });
 await assert.rejects(()=>scanner.scanInstrument("BTC-USDT-SWAP"),/TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED/);
});

test("rejects unsupported instruments and non-5m strategy bars",async()=>{
 const scanner=createOkxDemoStrategyScanner({
  mode:"demo",publicClient:{getCandles:async()=>candles(),getMarketSnapshot:async()=>market("BTC-USDT-SWAP")}
 });
 assert.equal(typeof scanner.scanAll,"function");
 assert.equal(scanner.submitOrder,undefined);
 assert.equal(scanner.approveIntent,undefined);
 await assert.rejects(()=>scanner.scanInstrument("DOGE-USDT-SWAP"),/INSTRUMENT_NOT_ALLOWED/);
 assert.throws(()=>createOkxDemoStrategyScanner({mode:"demo",publicClient:{getCandles(){},getMarketSnapshot(){}},bar:"15m"}),/INVALID_DEMO_STRATEGY_SCANNER/);
});
