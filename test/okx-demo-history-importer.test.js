import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStrategyLedger } from "../src/sqlite-strategy-ledger.js";
import { syncOkxDemoPnlHistory, syncOkxDemoPnlHistoryIncremental } from "../src/okx-demo-history-importer.js";

const SOURCE="OKX_DEMO_PRIVATE_REST";
const envelope=data=>({source:SOURCE,mode:"demo",readOnly:true,data});
const fill=(instId,billId)=>({
  instType:"SWAP",instId,billId,tradeId:"trade-"+billId,fillTime:"1799999999000",
  fillPnl:"-0.1",fee:"-0.01",feeCcy:"USDT",subType:"5",posSide:"long"
});
const bill=(instId,billId,subType)=>({
  instType:"SWAP",instId,billId,type:"8",subType,ts:"1799999998000",
  ccy:"USDT",mgnMode:"isolated",balChg:subType==="174"?"0.02":"-0.01",pnl:subType==="174"?"0.02":"-0.01"
});

function fakeLedger(){
  const checkpoints=new Map(),commits=[];
  return {
    commits,
    getImportCheckpoint:key=>checkpoints.get(key)??null,
    commitRealizedPnlImportPage(value){
      const prior=checkpoints.get(value.streamKey);
      if(prior?.complete)throw new Error("IMPORT_STREAM_ALREADY_COMPLETE");
      if(prior?.cursorBillId&&value.cursorBillId!==null&&BigInt(value.cursorBillId)>=BigInt(prior.cursorBillId))throw new Error("IMPORT_CURSOR_NOT_ADVANCING");
      const next={streamKey:value.streamKey,cursorBillId:value.cursorBillId,complete:value.complete,
        baselineHighWaterBillId:value.baselineHighWaterBillId??prior?.baselineHighWaterBillId??(!prior&&value.complete&&value.events.length===0?"0":null),
        pagesCommitted:(prior?.pagesCommitted??0)+1,rowsCommitted:(prior?.rowsCommitted??0)+value.events.length};
      checkpoints.set(value.streamKey,next);commits.push({...value});
      return {appended:value.events.length,duplicates:0,...next};
    }
  };
}

function pagedClient(){
  const calls=[];
  const pages=new Map();
  for(const instId of ["BTC-USDT-SWAP","ETH-USDT-SWAP"]){
    pages.set("fills:"+instId,[
      [fill(instId,"200"),fill(instId,"199")],
      [fill(instId,"198")]
    ]);
    pages.set("funding:"+instId,[
      [bill(instId,"300","8"),bill(instId,"299","173")],
      [bill(instId,"298","174")]
    ]);
  }
  const next=(kind)=>async({instId,after,limit})=>{
    calls.push({kind,instId,after,limit});
    const list=pages.get(kind+":"+instId);
    return envelope(list?.shift()??[]);
  };
  return {calls,getFillsHistory:next("fills"),getFundingBillsHistory:next("funding")};
}

test("imports four independent Demo streams with bounded pages and durable cursors",async()=>{
  const ledger=fakeLedger(),client=pagedClient();
  const first=await syncOkxDemoPnlHistory({
    mode:"demo",accountClient:client,ledger,limit:2,maxPagesPerStream:1,clock:()=>1800000000000
  });
  assert.equal(first.complete,false);
  assert.equal(first.streams.length,4);
  assert.equal(first.streams.every(x=>x.pagesThisRun===1&&!x.complete),true);
  assert.equal(ledger.commits.length,4);
  assert.equal(ledger.commits.find(x=>x.streamKey==="okx_demo_funding:BTC-USDT-SWAP").events.length,1);
  assert.equal(ledger.commits.find(x=>x.streamKey==="okx_demo_funding:BTC-USDT-SWAP").cursorBillId,"299");
  assert.equal(ledger.commits.every(x=>x.complete===false),true);

  const second=await syncOkxDemoPnlHistory({
    mode:"demo",accountClient:client,ledger,limit:2,maxPagesPerStream:1,clock:()=>1800000001000
  });
  assert.equal(second.complete,true);
  assert.equal(second.streams.every(x=>x.complete),true);
  assert.equal(ledger.commits.length,8);
  assert.deepEqual(client.calls.filter(x=>x.after!==undefined).map(x=>x.after),["199","199","299","299"]);
  assert.equal(ledger.commits.find(x=>x.streamKey==="okx_demo_funding:ETH-USDT-SWAP"&&x.cursorBillId==="298").events[0].pnlUsdt,0.02);
});

test("skips already complete streams and does not make unnecessary API calls",async()=>{
  const ledger=fakeLedger(),client=pagedClient();
  await syncOkxDemoPnlHistory({mode:"demo",accountClient:client,ledger,limit:2,maxPagesPerStream:1});
  const before=client.calls.length;
  for(const key of ["okx_demo_fills:BTC-USDT-SWAP","okx_demo_fills:ETH-USDT-SWAP","okx_demo_funding:BTC-USDT-SWAP","okx_demo_funding:ETH-USDT-SWAP"]){
    const checkpoint=ledger.getImportCheckpoint(key);
    checkpoint.complete=true;
  }
  const completeLedger={...ledger,getImportCheckpoint:key=>({...ledger.getImportCheckpoint(key),complete:true})};
  const result=await syncOkxDemoPnlHistory({mode:"demo",accountClient:client,ledger:completeLedger,limit:2});
  assert.equal(result.complete,true);
  assert.equal(client.calls.length,before);
  assert.equal(result.streams.every(x=>x.skipped),true);
});

test("fails closed on non-Demo mode, missing dependencies, bad page budget and untagged response",async()=>{
  const ledger=fakeLedger(),client=pagedClient();
  await assert.rejects(()=>syncOkxDemoPnlHistory({mode:"live",accountClient:client,ledger}),/DEMO_MODE_REQUIRED/);
  await assert.rejects(()=>syncOkxDemoPnlHistory({mode:"demo",accountClient:client,ledger:{}}),/IMPORT_DEPENDENCIES_REQUIRED/);
  await assert.rejects(()=>syncOkxDemoPnlHistory({mode:"demo",accountClient:client,ledger,maxPagesPerStream:21}),/INVALID_IMPORT_PAGE_BUDGET/);
  const badClient={...client,getFillsHistory:async()=>({data:[]})};
  await assert.rejects(()=>syncOkxDemoPnlHistory({mode:"demo",accountClient:badClient,ledger}),/OKX_DEMO_HISTORY_ENVELOPE_INVALID/);
});


test("runs the importer against real SQLite and restores completed stream checkpoints after reopen",async()=>{
  const directory=mkdtempSync(join(tmpdir(),"okx-demo-importer-"));
  const filename=join(directory,"strategy.sqlite");
  let ledger=new SqliteStrategyLedger({filename});
  const client={
    getFillsHistory:async({instId})=>envelope([fill(instId,instId.startsWith("BTC")?"501":"601")]),
    getFundingBillsHistory:async({instId})=>envelope([bill(instId,instId.startsWith("BTC")?"701":"801","173")])
  };
  try{
    const result=await syncOkxDemoPnlHistory({
      mode:"demo",accountClient:client,ledger,limit:2,maxPagesPerStream:2,clock:()=>1800000000000
    });
    assert.equal(result.complete,true);
    assert.equal(ledger.getEvents({eventType:"realized_pnl"}).length,4);
    assert.equal(ledger.getImportCheckpoint("okx_demo_fills:BTC-USDT-SWAP").complete,true);
    ledger.close();
    ledger=new SqliteStrategyLedger({filename});
    assert.equal(ledger.getEvents({eventType:"realized_pnl"}).length,4);
    assert.equal(ledger.getImportCheckpoint("okx_demo_funding:ETH-USDT-SWAP").cursorBillId,"801");
    const rerun=await syncOkxDemoPnlHistory({
      mode:"demo",accountClient:client,ledger,limit:2,maxPagesPerStream:2,clock:()=>1800000001000
    });
    assert.equal(rerun.complete,true);
    assert.equal(rerun.streams.every(x=>x.skipped),true);
    assert.equal(ledger.getEvents({eventType:"realized_pnl"}).length,4);
  }finally{
    ledger.close();
    rmSync(directory,{recursive:true,force:true});
  }
});


test("incremental importer awaits every Durable Object RPC before inspecting or advancing state",async()=>{
  const states=new Map(),calls=[],commits=[];
  const ledger={
    async beginIncrementalRefresh(key,startedAt){
      calls.push("begin:"+key);
      states.set(key,{streamKey:key,status:"RUNNING",targetHighWaterBillId:"0",
        inProgressAfterBillId:null,lastSuccessfulHighWaterBillId:"99",pagesCommitted:0,rowsCommitted:0});
    },
    async getIncrementalRefreshState(key){
      calls.push("state:"+key);
      return states.get(key);
    },
    async commitIncrementalPnlRefreshPage(value){
      calls.push("commit:"+value.streamKey);
      commits.push(value);
      const state=states.get(value.streamKey);
      state.status=value.status;
      state.updatedAt=value.committedAt;
      state.inProgressAfterBillId=null;
      state.pagesCommitted+=1;
      state.rowsCommitted+=value.records.length;
      return {status:value.status};
    }
  };
  const accountClient={
    async getFillsHistory({instId}){
      return envelope([{instType:"SWAP",instId,billId:"100",tradeId:"trade-"+instId,
        feeCcy:"USDT",posSide:"net",subType:"1",fillPnl:"-0.1",fee:"-0.01",fillTime:"1799999999000"}]);
    },
    async getFundingBillsHistory({instId}){
      return envelope([{instType:"SWAP",instId,billId:"100",type:"8",ccy:"USDT",mgnMode:"isolated",
        subType:"173",balChg:"-0.01",pnl:"-0.01",ts:"1799999998000"}]);
    }
  };
  const result=await syncOkxDemoPnlHistoryIncremental({
    mode:"demo",accountClient,ledger,clock:()=>1800000000000,limit:10,maxPagesPerStream:1
  });
  assert.equal(result.complete,true);
  assert.equal(result.streams.length,4);
  assert.equal(result.streams.every(item=>item.status==="COMPLETE"),true);
  assert.equal(calls.filter(call=>call.startsWith("begin:")).length,4);
  assert.equal(calls.filter(call=>call.startsWith("commit:")).length,4);
  assert.equal(calls.filter(call=>call.startsWith("state:")).length,8);
  assert.equal(commits.every(value=>value.historyExhausted===true&&value.pageLimit===10),true);
});
