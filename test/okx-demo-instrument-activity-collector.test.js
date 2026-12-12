import test from "node:test";
import assert from "node:assert/strict";
import { collectOkxDemoInstrumentActivityEvidence } from "../src/okx-demo-instrument-activity-collector.js";

const proposal={mode:"demo",product:"SWAP",instrumentId:"BTC-USDT-SWAP",direction:"long"};
const parentOrder={instId:proposal.instrumentId,ordId:"10001",cTime:"1800000000000"};
const tagged=data=>({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data});
const row=(billId,ordId,tradeId,fillTime)=>({instId:proposal.instrumentId,billId,ordId,tradeId,fillTime});
const now=1800000004000;

test("collects all instrument fills across pages without an order filter",async()=>{
 const pages=[
  [row("9003","20001","30003","1800000003000"),row("9002","10001","30002","1800000002000")],
  [row("9001","77777","30001","1799999999000")]
 ];
 const calls=[];
 const result=await collectOkxDemoInstrumentActivityEvidence({
  accountClient:{async getFillsHistory(args){calls.push(args);return tagged(pages[calls.length-1]);}},
  proposal,parentOrder,observedAt:now,pageLimit:2,maxPages:3
 });
 assert.equal(result.historyComplete,true);
 assert.equal(result.historyPagesFetched,2);
 assert.equal(result.historyRecordCount,3);
 assert.equal(result.relevantFillCount,2);
 assert.deepEqual(result.fills.map(x=>x.ordId),["20001","10001"]);
 assert.equal(calls[0].ordId,undefined);
 assert.equal(calls[1].after,"9002");
 assert.equal(result.positionReconciled,false);
});
test("fails closed when pagination cap is reached before terminal page",async()=>{
 await assert.rejects(()=>collectOkxDemoInstrumentActivityEvidence({
  accountClient:{async getFillsHistory(){return tagged([
   row("9003","20001","30003","1800000003000"),
   row("9002","10001","30002","1800000002000")
  ]);}},proposal,parentOrder,observedAt:now,pageLimit:2,maxPages:1
 }),/INSTRUMENT_ACTIVITY_HISTORY_PAGE_LIMIT_REACHED/);
});
test("rejects untrusted activity history",async()=>{
 await assert.rejects(()=>collectOkxDemoInstrumentActivityEvidence({
  accountClient:{async getFillsHistory(){return {mode:"demo",readOnly:false,source:"OKX_DEMO_PRIVATE_REST",data:[]};}},
  proposal,parentOrder,observedAt:now
 }),/INSTRUMENT_ACTIVITY_HISTORY_UNTRUSTED/);
});
test("rejects malformed timestamps and fills newer than observation",async()=>{
 await assert.rejects(()=>collectOkxDemoInstrumentActivityEvidence({
  accountClient:{async getFillsHistory(){return tagged([row("9001","10001","30001","bad")]);}},
  proposal,parentOrder,observedAt:now
 }),/INSTRUMENT_ACTIVITY_FILL_TIMESTAMP_INVALID/);
 await assert.rejects(()=>collectOkxDemoInstrumentActivityEvidence({
  accountClient:{async getFillsHistory(){return tagged([row("9001","10001","30001","1800000005000")]);}},
  proposal,parentOrder,observedAt:now
 }),/INSTRUMENT_ACTIVITY_FILL_AFTER_OBSERVATION/);
});
test("rejects an invalid intent scope",async()=>{
 await assert.rejects(()=>collectOkxDemoInstrumentActivityEvidence({
  accountClient:{async getFillsHistory(){return tagged([]);}},
  proposal:{...proposal,instrumentId:"DOGE-USDT-SWAP"},parentOrder,observedAt:now
 }),/INVALID_INSTRUMENT_ACTIVITY_SCOPE/);
});
