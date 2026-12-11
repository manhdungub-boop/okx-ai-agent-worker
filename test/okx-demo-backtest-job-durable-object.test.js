import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createOkxDemoBacktestJobLedgerRpcClass } from "../src/okx-demo-backtest-job-durable-object.js";

const now=1800000000000,HOUR=3600000,BAR=300000;
class Base { constructor(ctx,env){this.ctx=ctx;this.env=env;} }
function storage(){
 const db=new DatabaseSync(":memory:");
 return {
  sql:{exec(query,...args){
   const statement=db.prepare(query);
   if(statement.columns().length)return {toArray:()=>statement.all(...args)};
   statement.run(...args);return {toArray:()=>[]};
  }},
  transactionSync(callback){db.exec("BEGIN");try{const result=callback();db.exec("COMMIT");return result;}catch(error){db.exec("ROLLBACK");throw error;}},
  async setAlarm(value){this.alarmAt=value;},
  async deleteAlarm(){this.alarmAt=null;},
  getAlarm(){return this.alarmAt??null;},
  db
 };
}
function fixture({fetchImpl,windowMs=50*HOUR,maxPagesPerAlarm=8,maxRows=1000,backtest=()=>({
 candleCount:600,splitTimestamp:now-25*HOUR,assumptions:{fundingSource:"OKX_REALIZED_RATE_AND_HISTORICAL_MARK_PRICE"},
 inSample:{metrics:{tradeCount:4}},outOfSample:{metrics:{tradeCount:2}},
 gate:{passed:false,reason:"OUT_OF_SAMPLE_GATE_NOT_PASSED",fundingPaidUsdt:0,fundingReceivedUsdt:0}
})}={}){
 let currentTime=now;
 const store=storage(),ctx={storage:store,blockConcurrencyWhile(callback){return callback();}};
 const Klass=createOkxDemoBacktestJobLedgerRpcClass(Base,{
  fetchImpl,clock:()=>currentTime,windowMs,maxPagesPerAlarm,maxRows,backtest
 });
 return {ledger:new Klass(ctx,{}),store,setNow(value){currentTime=value;}};
}
function historyFetch(){
 const start=now-50*HOUR;
 const candles=Array.from({length:600},(_,i)=>{
  const ts=start+i*BAR,close=50000+i*0.2,open=close-0.1;
  return [String(ts),String(open),String(close+1),String(open-1),String(close),"10","10","500000","1"];
 });
 const funding=[56,48,40,32,24,16,8].map(hours=>({
  instId:"BTC-USDT-SWAP",fundingTime:String(now-hours*HOUR),realizedRate:"0.0001"
 }));
 const marks=Array.from({length:100},(_,i)=>{
  const ts=now-i*HOUR;return [String(ts),"60000","60100","59900","60050","1"];
 });
 return async(url)=>{
  const parsed=new URL(url),path=parsed.pathname,after=parsed.searchParams.get("after");
  let data;
  if(path==="/api/v5/public/instruments"){
   data=[{instType:"SWAP",instId:"BTC-USDT-SWAP",state:"live",ctType:"linear",settleCcy:"USDT",
    baseCcy:"BTC",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1",tickSz:"0.1"}];
  }else if(path==="/api/v5/market/history-candles"){
   data=candles.filter(row=>after===null?true:Number(row[0])<Number(after)).sort((a,b)=>Number(b[0])-Number(a[0])).slice(0,100);
  }else if(path==="/api/v5/public/funding-rate-history"){
   data=funding.filter(row=>after===null?true:Number(row.fundingTime)<Number(after)).sort((a,b)=>Number(b.fundingTime)-Number(a.fundingTime)).slice(0,400);
  }else if(path==="/api/v5/market/history-mark-price-candles"){
   data=marks.filter(row=>after===null?true:Number(row[0])<Number(after)).sort((a,b)=>Number(b[0])-Number(a[0])).slice(0,100);
  }else throw new Error("UNEXPECTED_ENDPOINT");
  return new Response(JSON.stringify({code:"0",msg:"",data}),{status:200,headers:{"content-type":"application/json"}});
 };
}

test("resumes bounded pages, stores complete history, and finalizes read-only backtest result",async()=>{
 const {ledger,store,setNow}=fixture({fetchImpl:historyFetch()});
 const started=await ledger.startJob({jobId:"00000000-0000-4000-8000-000000000001",ownerSubject:"reviewer",instrumentId:"BTC-USDT-SWAP",now});
 assert.equal(started.status,"QUEUED");
 assert.equal(await store.getAlarm(),now+1000);
 await ledger.alarm();
 const hidden=await ledger.getJob({jobId:started.jobId,ownerSubject:"different-reviewer",now});
 assert.equal(hidden,null);
 const job=await ledger.getJob({jobId:started.jobId,ownerSubject:"reviewer",now});
 assert.equal(job.status,"COMPLETED");
 assert.equal(job.candleCount,600);
 assert.equal(job.fundingEventCount,7);
 assert.equal(job.markCandleCount,51);
 assert.equal(job.pagesFetched,8);
 assert.equal(job.result.readOnly,true);
 assert.equal(job.result.ordersSubmitted,false);
 assert.equal(job.result.gate.passed,false);
 await assert.rejects(()=>ledger.startJob({jobId:"00000000-0000-4000-8000-000000000007",
  ownerSubject:"reviewer",instrumentId:"BTC-USDT-SWAP",now}),/BACKTEST_JOB_COOLDOWN_ACTIVE/);
 assert.equal(await store.getAlarm(),now+24*HOUR);
 setNow(now+24*HOUR);await ledger.alarm();
 assert.equal(await ledger.getJob({jobId:started.jobId,ownerSubject:"reviewer",now:now+24*HOUR}),null);
 assert.equal(await store.getAlarm(),null);
});

test("caps page work per alarm and continues with a durable cursor",async()=>{
 const {ledger,store}=fixture({fetchImpl:historyFetch(),maxPagesPerAlarm:2});
 const started=await ledger.startJob({jobId:"00000000-0000-4000-8000-000000000002",ownerSubject:"reviewer",instrumentId:"BTC-USDT-SWAP",now});
 await ledger.alarm();
 let job=await ledger.getJob({jobId:started.jobId,ownerSubject:"reviewer",now});
 assert.equal(job.status,"RUNNING");
 assert.equal(job.pagesFetched,2);
 assert.equal(await store.getAlarm(),now+1000);
 await ledger.alarm();
 job=await ledger.getJob({jobId:started.jobId,ownerSubject:"reviewer",now});
 assert.equal(job.pagesFetched,4);
});

test("rejects a second active job and supports reviewer cancellation",async()=>{
 const {ledger,store}=fixture({fetchImpl:historyFetch()});
 const first=await ledger.startJob({jobId:"00000000-0000-4000-8000-000000000003",ownerSubject:"reviewer",instrumentId:"ETH-USDT-SWAP",now});
 await assert.rejects(()=>ledger.startJob({jobId:"00000000-0000-4000-8000-000000000004",ownerSubject:"reviewer",instrumentId:"BTC-USDT-SWAP",now}),/BACKTEST_JOB_ALREADY_RUNNING/);
 assert.equal(await ledger.getJob({jobId:first.jobId,ownerSubject:"different-reviewer",now}),null);
 assert.equal(await ledger.cancelJob({jobId:first.jobId,ownerSubject:"different-reviewer",now}),null);
 const cancelled=await ledger.cancelJob({jobId:first.jobId,ownerSubject:"reviewer",now});
 assert.equal(cancelled.status,"CANCELLED");
 assert.equal(await store.getAlarm(),now+24*HOUR);
});

test("fails closed on empty history page and unsupported instrument",async()=>{
 const {ledger}=fixture({fetchImpl:async url=>{
  const path=new URL(url).pathname;
  const data=path==="/api/v5/public/instruments"
   ?[{instType:"SWAP",instId:"BTC-USDT-SWAP",state:"live",ctType:"linear",settleCcy:"USDT",
      baseCcy:"BTC",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1",tickSz:"0.1"}]
   :[];
  return new Response(JSON.stringify({code:"0",data}),{
   status:200,headers:{"content-type":"application/json"}
  });
 }});
 const started=await ledger.startJob({jobId:"00000000-0000-4000-8000-000000000005",ownerSubject:"reviewer",instrumentId:"BTC-USDT-SWAP",now});
 await ledger.alarm();
 const job=await ledger.getJob({jobId:started.jobId,ownerSubject:"reviewer",now});
 assert.equal(job.status,"FAILED");
 assert.equal(job.errorCode,"BACKTEST_HISTORY_PAGE_EMPTY");
 await assert.rejects(()=>ledger.startJob({jobId:"00000000-0000-4000-8000-000000000006",instrumentId:"DOGE-USDT-SWAP",now}),/BACKTEST_JOB_INPUT_INVALID/);
});

test("enforces a 24-hour cooldown between full history jobs",async()=>{
 const {ledger}=fixture({fetchImpl:historyFetch()});
 const first=await ledger.startJob({jobId:"00000000-0000-4000-8000-000000000008",
  ownerSubject:"reviewer",instrumentId:"BTC-USDT-SWAP",now});
 await ledger.cancelJob({jobId:first.jobId,ownerSubject:"reviewer",now});
 await assert.rejects(()=>ledger.startJob({jobId:"00000000-0000-4000-8000-000000000009",
  ownerSubject:"reviewer",instrumentId:"ETH-USDT-SWAP",now:now+23*HOUR}),/BACKTEST_JOB_COOLDOWN_ACTIVE/);
 await assert.doesNotReject(()=>ledger.startJob({jobId:"00000000-0000-4000-8000-000000000010",
  ownerSubject:"reviewer",instrumentId:"ETH-USDT-SWAP",now:now+24*HOUR}));
});

test("deletes expired job rows and their historical data on the expiry alarm",async()=>{
 const {ledger,store,setNow}=fixture({fetchImpl:historyFetch()});
 const started=await ledger.startJob({jobId:"00000000-0000-4000-8000-000000000007",
  ownerSubject:"reviewer",instrumentId:"BTC-USDT-SWAP",now});
 setNow(now+24*HOUR);
 await ledger.alarm();
 assert.equal(await ledger.getJob({jobId:started.jobId,ownerSubject:"reviewer",now:now+24*HOUR}),null);
 const rows=store.sql.exec("SELECT COUNT(*) AS n FROM okx_demo_backtest_jobs").toArray();
 assert.equal(Number(rows[0].n),0);
});
