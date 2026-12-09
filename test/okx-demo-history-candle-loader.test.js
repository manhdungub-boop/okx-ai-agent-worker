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

test("loads bounded chronological 5m history across latest and older public pages",async()=>{
 const calls=[];
 const publicClient={
  async getCandles(instId,bar,limit){calls.push(["latest",instId,bar,limit]);return {
   code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,
   data:rows(300,300)
  };},
  async getHistoryCandles(instId,bar,limit,after){calls.push(["history",instId,bar,limit,after]);return {
   code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,
   data:rows(after===String(now-300*300000)?200:100,100)
  };}
 };
 const result=await loadOkxDemoHistoryCandles({mode:"demo",publicClient,instrumentId:"BTC-USDT-SWAP",
  clock:()=>now,pageSize:300,maxPages:3,minCandles:500,minRequestIntervalMs:0});
 assert.equal(result.data.length,500);
 assert.equal(result.pagesFetched,3);
 assert.equal(result.data[0][0],String(now-500*300000));
 assert.equal(result.data.at(-1)[0],String(now-300000));
 assert.equal(calls.length,3);
 assert.equal(calls[1][3],100);
 assert.equal(calls[1][4],String(now-300*300000));
 assert.equal(calls[2][3],100);
});

test("serializes concurrent historical page requests with a minimum interval",async()=>{
 const starts=[];
 const publicClient={
  async getCandles(instId,bar,limit){starts.push(Date.now());return {
   code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,data:rows(300,300)
  };},
  async getHistoryCandles(instId,bar,limit,after){starts.push(Date.now());return {
   code:"0",source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar,
   data:rows(after===String(now-300*300000)?200:100,100)
  };}
 };
 const load=()=>loadOkxDemoHistoryCandles({mode:"demo",publicClient,instrumentId:"BTC-USDT-SWAP",
  clock:()=>now,pageSize:300,maxPages:3,minCandles:500,minRequestIntervalMs:30});
 await Promise.all([load(),load()]);
 assert.equal(starts.length,6);
 for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=20,
  "requests from concurrent backtests must not burst together");
});

test("fails closed when history is untrusted or too short",async()=>{
 const publicClient={
  async getCandles(instId,bar){return {code:"0",source:"CALLER",authenticated:false,instrumentId:instId,bar,data:[]};},
  async getHistoryCandles(){throw new Error("must not be called");}
 };
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",publicClient,
  instrumentId:"BTC-USDT-SWAP",clock:()=>now,pageSize:300,maxPages:2,minCandles:500}),
  /UNTRUSTED_LATEST_CANDLE_PAGE/);
});

test("enforces hard pagination bounds and allowlisted instruments",async()=>{
 await assert.rejects(()=>loadOkxDemoHistoryCandles({mode:"demo",instrumentId:"DOGE-USDT-SWAP",
  publicClient:{getCandles(){},getHistoryCandles(){}},pageSize:300,maxPages:2,minCandles:500}),
  /INVALID_HISTORY_CANDLE_LOADER/);
});
