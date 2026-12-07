import test from "node:test";
import assert from "node:assert/strict";
import { syncOkxDemoEquitySnapshot } from "../src/okx-demo-equity-snapshot.js";

const now=1800000000000;
const response=(overrides={})=>({
  source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,
  data:[{ts:String(now-1000),balData:[{ccy:"BTC",eq:"1"},{ccy:"USDT",eq:"48.5"}],posData:[],...overrides}]
});

test("records a fresh observation while retaining OKX account-update timestamp separately",async()=>{
  let event,baseline;
  const result=await syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response({totalEq:"999999"})},
    ledger:{
      getInitialEquityBaseline:()=>null,
      recordInitialEquityBaseline:value=>{baseline=value;return {appended:true};},
      appendEquitySnapshot:value=>{event=value;return {appended:true};}
    },
    clock:()=>now
  });
  assert.deepEqual(result,{appended:true});
  assert.equal(event.equityUsdt,48.5);
  assert.equal(event.occurredAt,now);
  assert.equal(event.source,"okx_demo_account_position_risk");
  assert.equal(event.sourceRef,String(now-1000)+":"+String(now));
  assert.equal(event.details.accountSnapshotTimestamp,now-1000);
  assert.equal(event.details.observedAt,now);
  assert.equal(event.details.accountingField,"balData.USDT.eq");
  assert.equal(event.details.totalEqIgnored,true);
  assert.equal(baseline.baselineId,`okx_demo_equity_baseline:${now-1000}`);
  assert.equal(baseline.occurredAt,now-1000);
  assert.equal(baseline.equityUsdt,48.5);
  assert.equal(baseline.source,"OKX_DEMO_PRIVATE_REST");
  assert.equal(baseline.sourceRef,String(now-1000));
});

test("fails closed for Live, untrusted, future-dated and malformed account snapshots",async()=>{
  const ledger={appendEquitySnapshot(){}};
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"live",accountClient:{getAccountPositionRisk:async()=>response()},ledger,clock:()=>now
  }),/DEMO_MODE_REQUIRED/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>({...response(),mode:"live"})},ledger,clock:()=>now
  }),/UNTRUSTED_EQUITY_SNAPSHOT/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response({ts:String(now+1000)})},ledger,clock:()=>now
  }),/EQUITY_SNAPSHOT_TIMESTAMP_INVALID/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response({balData:[{ccy:"USDT",eq:"NaN"}]})},ledger,clock:()=>now
  }),/USDT_EQUITY_INVALID/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response({balData:[]})},ledger,clock:()=>now
  }),/USDT_EQUITY_MISSING_OR_AMBIGUOUS/);
});

test("requires a durable equity ledger and valid clock configuration",async()=>{
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response()},ledger:{},clock:()=>now
  }),/EQUITY_SNAPSHOT_DEPENDENCIES_REQUIRED/);
  await assert.rejects(()=>syncOkxDemoEquitySnapshot({
    mode:"demo",accountClient:{getAccountPositionRisk:async()=>response()},
    ledger:{appendEquitySnapshot(){}},clock:()=>Number.NaN
  }),/INVALID_EQUITY_SNAPSHOT_CLOCK/);
});


test("same exchange timestamp creates distinct receipt observations",async()=>{
  const events=[];
  const ledger={appendEquitySnapshot:value=>{events.push(value);return {appended:true};}};
  let tick=0;
  const clock=()=>now+(++tick);
  await syncOkxDemoEquitySnapshot({mode:"demo",accountClient:{getAccountPositionRisk:async()=>response()},ledger,clock});
  await syncOkxDemoEquitySnapshot({mode:"demo",accountClient:{getAccountPositionRisk:async()=>response()},ledger,clock});
  assert.notEqual(events[0].sourceRef,events[1].sourceRef);
  assert.equal(events[0].details.accountSnapshotTimestamp,events[1].details.accountSnapshotTimestamp);
});


test("rejects old exchange account data even when received just now",async()=>{
 let writes=0;
 await assert.rejects(()=>syncOkxDemoEquitySnapshot({
  mode:"demo",
  accountClient:{getAccountPositionRisk:async()=>({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,
   data:[{ts:String(now-30001),balData:[{ccy:"USDT",eq:"50"}],posData:[]}]})},
  ledger:{getInitialEquityBaseline:()=>null,recordInitialEquityBaseline(){writes++;},appendEquitySnapshot(){writes++;}},
  clock:()=>now,maxExchangeSnapshotAgeMs:30000
 }),/EQUITY_SNAPSHOT_EXCHANGE_DATA_STALE/);
 assert.equal(writes,0);
});
