import test from "node:test";
import assert from "node:assert/strict";
import { runOkxDemoStrategyBacktest } from "../src/okx-demo-strategy-backtest.js";

const now=1800000000000;
function fundingContext(){return {
 fundingHistory:{code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:"BTC-USDT-SWAP",complete:true,data:[]},
 markPriceHistory:{code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:"BTC-USDT-SWAP",bar:"1H",data:[]},
 contractSpec:{instrumentId:"BTC-USDT-SWAP",ctType:"linear",settleCcy:"USDT",baseCcy:"BTC",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1"}
};}
function payload(count=1200){
 const data=[];
 let prior=50000;
 for(let i=0;i<count;i++){
  const close=50000+i*0.03+150*Math.sin(i/12);
  const open=prior,high=Math.max(open,close)+25,low=Math.min(open,close)-25;
  data.push([String(now-(count-i)*300000),String(open),String(high),String(low),String(close),"100","1","1","1"]);
  prior=close;
 }
 return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:"BTC-USDT-SWAP",bar:"5m",data};
}

test("runs chronological in-sample and out-of-sample backtest without any execution capability",()=>{
 const history=payload();
 const result=runOkxDemoStrategyBacktest({
  mode:"demo",instrumentId:"BTC-USDT-SWAP",payload:history,clock:()=>now,...fundingContext(),
  minOutOfSampleTrades:1
 });
 assert.equal(result.readOnly,true);
 assert.equal(result.ordersSubmitted,false);
 assert.equal(result.strategy,"EMA_CROSS_LONG_V1");
 assert.equal(result.candleCount,1200);
 assert.equal(result.outOfSample.metrics.tradeCount,result.outOfSample.trades.length);
 assert.ok(result.inSample.trades.every(t=>t.entryTimestamp<=t.exitTimestamp));
 assert.ok(result.outOfSample.trades.every(t=>t.entryTimestamp<=t.exitTimestamp));
 const candleTimes=new Set(history.data.map(row=>Number(row[0])));
 for(const trade of [...result.inSample.trades,...result.outOfSample.trades]){
  const exitOpen=trade.exitTimestamp-(trade.reason==="TIME_EXIT"||trade.reason==="TREND_EXIT"?300000:0);
  assert.ok(candleTimes.has(exitOpen));
 }
 assert.equal(typeof result.eligibleForDemoProposal,"boolean");
 assert.equal(result.gate.passed,result.eligibleForDemoProposal);
 assert.equal(result.assumptions.sameCandleBarrierOrder,"STOP_FIRST");
 assert.equal(result.assumptions.fundingSettlementPrice,"MARK_PRICE_1H_CANDLE_OPEN_AT_FUNDING_TIME");
 assert.equal(result.assumptions.fundingPricePrecision,"1H_MARK_CANDLE_OPEN_PROXY");
 assert.equal(result.submitOrder,undefined);
});

test("fails closed on untrusted, stale, gapped, or too-short historical candles",()=>{
 const good=payload();
 assert.throws(()=>runOkxDemoStrategyBacktest({mode:"demo",instrumentId:"BTC-USDT-SWAP",
  payload:{...good,source:"caller"},clock:()=>now,...fundingContext()}),/TRUSTED_HISTORY_CANDLES_REQUIRED/);
 assert.throws(()=>runOkxDemoStrategyBacktest({mode:"demo",instrumentId:"BTC-USDT-SWAP",
  payload:payload(400),clock:()=>now,...fundingContext()}),/HISTORICAL_CANDLE_COUNT_INVALID/);
 const stale=payload();stale.data[stale.data.length-1][0]=String(now-10000000);
 assert.throws(()=>runOkxDemoStrategyBacktest({mode:"demo",instrumentId:"BTC-USDT-SWAP",
  payload:stale,clock:()=>now,...fundingContext()}),/HISTORICAL_CANDLE_DATA_STALE|HISTORICAL_CANDLE_GAP|HISTORICAL_CANDLE_INVALID/);
});

test("rejects unsupported instrument and invalid strategy assumptions",()=>{
 const good=payload();
 assert.throws(()=>runOkxDemoStrategyBacktest({mode:"demo",instrumentId:"DOGE-USDT-SWAP",
  payload:good,clock:()=>now,...fundingContext()}),/TRUSTED_HISTORY_CANDLES_REQUIRED/);
 assert.throws(()=>runOkxDemoStrategyBacktest({mode:"demo",instrumentId:"BTC-USDT-SWAP",
  payload:good,clock:()=>now,...fundingContext(),targetAtr:1}),/INVALID_BACKTEST_CONFIGURATION/);
});


test("rejects unaligned and duplicate 5m candle timestamps",()=>{
 const unaligned=payload();
 unaligned.data[500][0]=String(Number(unaligned.data[500][0])+1000);
 assert.throws(()=>runOkxDemoStrategyBacktest({mode:"demo",instrumentId:"BTC-USDT-SWAP",
  payload:unaligned,clock:()=>now,...fundingContext()}),/HISTORICAL_CANDLE_INVALID/);
 const duplicate=payload();
 duplicate.data[500][0]=duplicate.data[499][0];
 assert.throws(()=>runOkxDemoStrategyBacktest({mode:"demo",instrumentId:"BTC-USDT-SWAP",
  payload:duplicate,clock:()=>now,...fundingContext()}),/HISTORICAL_CANDLE_DUPLICATE_TIMESTAMP/);
});
