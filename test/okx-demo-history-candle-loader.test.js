import test from "node:test";
import assert from "node:assert/strict";
import { loadOkxDemoHistoryCandles } from "../src/okx-demo-history-candle-loader.js";

const now=1800000000000;
function rows(start,count){
 const result=[];
 for(let i=0;i<count;i++){
  const index=start+i,close=50000+index*0.1,ts=now-(600-index)*300000;
  result.push([String(ts),String(close-1),String(close+2),String(close-2),String(close),"10","1","1","1"]);
 }
 return result.reverse();
}

test("loads 600 closed 5m candles using six bounded history-candles pages",async()=>{
 const calls=[];
 const publicClient={
  async getHistoryCandles(instId,bar,limit,after){
   calls.push({instId,bar,limit,after});
   const pageIndex=calls.length-1;
   return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,
    data:rows(500-pageIndex*100,100)};
  }
 };
 const result=await loadOkxDemoHistoryCandles({mode:"demo",publicClient,instrumentId:"BTC-USDT-SWAP",
  clock:()=>now,pageSize:100,maxPages:6,minCandles:500});
 assert.equal(result.data.length,600);
 assert.equal(result.pagesFetched,6);
 assert.equal(result.data[0][0],String(now-600*300000));
 assert.equal(result.data.at(-1)[0],String(now-300000));
 assert.equal(calls.length,6);
 assert.equal(calls[0].after,undefined);
 assert.equal(calls[0].limit,100);
 assert.equal(calls[1].after,String(now-100*300000));
});

test("fails closed when a cursor page contains records newer than the cursor",async()=>{
 let call=0;
 const publicClient={async getHistoryCandles(instId,bar,limit,after){
  call++;
  return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,
   data:after===undefined?rows(500,100):rows(500,100)};
 }};
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",publicClient,
  instrumentId:"BTC-USDT-SWAP",clock:()=>now,pageSize:100,maxPages:6,minCandles:500}),
  /HISTORY_CANDLE_CURSOR_NOT_OLDER/);
 assert.equal(call,2);
});

test("fails closed when history is untrusted or too short",async()=>{
 const publicClient={async getHistoryCandles(instId,bar){return {
  code:"0",source:"CALLER",authenticated:false,instrumentId:instId,bar,data:[]
 };}};
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",publicClient,
  instrumentId:"BTC-USDT-SWAP",clock:()=>now,pageSize:100,maxPages:6,minCandles:500}),
  /UNTRUSTED_LATEST_CANDLE_PAGE/);
});

test("enforces OKX history pagination bounds and allowlisted instruments",async()=>{
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",instrumentId:"DOGE-USDT-SWAP",
  publicClient:{getHistoryCandles(){}},pageSize:100,maxPages:6,minCandles:500}),
  /INVALID_HISTORY_CANDLE_LOADER/);
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",instrumentId:"BTC-USDT-SWAP",
  publicClient:{getHistoryCandles(){}},pageSize:300,maxPages:2,minCandles:500}),
  /INVALID_HISTORY_CANDLE_LOADER/);
});
