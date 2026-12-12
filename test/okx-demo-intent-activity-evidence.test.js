import test from "node:test";
import assert from "node:assert/strict";
import { validateDemoIntentActivityEvidence } from "../src/okx-demo-intent-activity-evidence.js";
const now=1800000003000;
const proposal={mode:"demo",product:"SWAP",instrumentId:"BTC-USDT-SWAP",direction:"long"};
const parent={instId:proposal.instrumentId,ordId:"10001",cTime:"1800000000000",uTime:"1800000001000",accFillSz:"1"};
const childEvidence={verified:true,totalExitSize:"0.4",remainingContracts:"0.6",
 childOrders:[{ordId:"20001",filledSize:"0.4"}]};
const fill=(ordId,tradeId,size,side)=>({instId:proposal.instrumentId,ordId,tradeId,fillTime:"1800000002000",
 fillSz:size,fillPx:"50000",side,posSide:"long"});
const valid=[fill("10001","30001","1","buy"),fill("20001","30002","0.4","sell")];
const input={proposal,parentOrder:parent,childEvidence,fills:valid,historyComplete:true,observedAt:now};
test("attributes all complete instrument fills and derives remaining contracts",()=>{
 const result=validateDemoIntentActivityEvidence(input);
 assert.equal(result.verified,true); assert.equal(result.remainingContracts,"0.6");
 assert.equal(result.uniqueTradeCount,2); assert.equal(result.positionReconciled,false);
});
test("fails closed when complete history proof is absent",()=>{
 assert.throws(()=>validateDemoIntentActivityEvidence({...input,historyComplete:false}),/INTENT_ACTIVITY_EVIDENCE_INCOMPLETE/);
});
test("fails closed on an unrelated fill for the same instrument",()=>{
 assert.throws(()=>validateDemoIntentActivityEvidence({...input,fills:[...valid,fill("99999","30003","0.1","sell")]}),/UNAPPROVED_INSTRUMENT_ACTIVITY/);
});
test("fails closed on duplicate trade IDs",()=>{
 assert.throws(()=>validateDemoIntentActivityEvidence({...input,fills:[...valid,fill("10001","30001","0.1","buy")]}),/INSTRUMENT_ACTIVITY_FILL_INVALID/);
});
test("requires parent fill sum to equal exchange accumulated fill",()=>{
 assert.throws(()=>validateDemoIntentActivityEvidence({...input,fills:[fill("20001","30002","0.4","sell")]}),/PARENT_FILL_TOTAL_MISMATCH/);
});
test("rejects unexpected close-side fill direction",()=>{
 assert.throws(()=>validateDemoIntentActivityEvidence({...input,fills:[fill("10001","30001","1","sell"),valid[1]]}),/INSTRUMENT_ACTIVITY_SIDE_MISMATCH/);
});
test("rejects history records before parent creation or after observation",()=>{
 assert.throws(()=>validateDemoIntentActivityEvidence({...input,fills:[{...valid[0],fillTime:"1799999999999"},valid[1]]}),/INSTRUMENT_ACTIVITY_FILL_INVALID/);
});
test("rejects exits larger than parent entry",()=>{
 assert.throws(()=>validateDemoIntentActivityEvidence({...input,childEvidence:{...childEvidence,totalExitSize:"1.1",remainingContracts:"0"}}),/INTENT_ACTIVITY_QUANTITY_INVALID/);
});
