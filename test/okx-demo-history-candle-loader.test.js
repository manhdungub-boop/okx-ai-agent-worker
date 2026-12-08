import test from "node:test";
import assert from "node:assert/strict";
import { loadOkxDemoHistoryCandles } from "../src/okx-demo-history-candle-loader.js";

const now=1800000000000;
function rows(start,count){
 const result=[];
 for(let i=0;i<count;i++){
  const close=50000+(start+i)*0.1,ts=now-(600-start-i)*300000;
  result.push([String(ts),String(close-1),String(close+2),String(close-2),String(close),"10","1","1","1"]);
 }
 return result;
}

test("loads 600 bounded 5m candles using recent and history endpoints",async()=>{
 const calls=[];
 const publicClient={
  async getCandles(instId,bar,limit){
   calls.push({endpoint:"recent",instId,bar,limit});
   return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,data:rows(500,100)};
  },
  async getHistoryCandles(instId,bar,limit,after){
   calls.push({endpoint:"history",instId,bar,limit,after});
   const cursorIndex=600-(now-Number(after))/300000;
   return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,data:rows(cursorIndex-100,100)};
  }
 };
 const result=await loadOkxDemoHistoryCandles({mode:"demo",publicClient,instrumentId:"BTC-USDT-SWAP",
  clock:()=>now,pageSize:100,maxPages:6,minCandles:500});
 assert.equal(result.data.length,600);
 assert.equal(result.pagesFetched,6);
 assert.equal(result.data[0][0],String(now-600*300000));
 assert.equal(result.data.at(-1)[0],String(now-300000));
 assert.equal(calls.length,6);
 assert.equal(calls[0].endpoint,"recent");
 assert.equal(calls[0].limit,100);
 assert.equal(calls[1].endpoint,"history");
 assert.equal(calls[1].limit,100);
 assert.equal(calls[1].after,String(now-100*300000));
});

test("fails closed when a history cursor page contains newer records",async()=>{
 let calls=0;
 const publicClient={
  async getCandles(instId,bar){calls++;return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,data:rows(500,100)};},
  async getHistoryCandles(instId,bar){calls++;return {code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,data:rows(500,100)};}
 };
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",publicClient,
  instrumentId:"BTC-USDT-SWAP",clock:()=>now,pageSize:100,maxPages:6,minCandles:500}),
  /HISTORY_CANDLE_CURSOR_NOT_OLDER/);
 assert.equal(calls,2);
});

test("fails closed when the latest history page is untrusted",async()=>{
 const publicClient={
  async getCandles(instId,bar){return {code:"0",source:"UNTRUSTED",authenticated:false,instrumentId:instId,bar,data:[]};},
  async getHistoryCandles(){}
 };
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",publicClient,
  instrumentId:"BTC-USDT-SWAP",clock:()=>now,pageSize:100,maxPages:6,minCandles:500}),
  /UNTRUSTED_LATEST_CANDLE_PAGE/);
});

test("enforces hard pagination bounds and allowlisted instruments",async()=>{
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",instrumentId:"DOGE-USDT-SWAP",
  publicClient:{getCandles(){},getHistoryCandles(){}},pageSize:100,maxPages:6,minCandles:500}),
  /INVALID_HISTORY_CANDLE_LOADER/);
});
