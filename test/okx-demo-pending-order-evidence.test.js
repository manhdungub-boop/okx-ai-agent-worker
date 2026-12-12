import test from "node:test";
import assert from "node:assert/strict";
import { collectOkxDemoPendingOrderEvidence } from "../src/okx-demo-pending-order-evidence.js";
const proposal={mode:"demo",instrumentId:"BTC-USDT-SWAP",algoClientOrderId:"demoProtect0001"};
const parentOrder={instId:proposal.instrumentId,ordId:"10001"};
const childEvidence={verified:true,childOrders:[{ordId:"20001"}]};
const tagged=data=>({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data});
const normal={instId:proposal.instrumentId,ordId:"10001"};
const algo=(ordType,algoId="30001")=>({instId:proposal.instrumentId,ordType,algoId,algoClOrdId:proposal.algoClientOrderId});
function setup({orders=[normal],algoRows={},untrustedType=null}={}) {
 const calls=[];
 const accountClient={
  async getPendingOrders(instId){calls.push(["standard",instId]);return tagged(orders);},
  async getPendingAlgoOrders({instId,ordType}){calls.push([ordType,instId]);return untrustedType===ordType?{mode:"demo",readOnly:false,source:"OKX_DEMO_PRIVATE_REST",data:[]} : tagged(algoRows[ordType]||[]);}
 };
 return {accountClient,calls};
}
test("accepts only this intent parent, linked children, and attached algo",async()=>{
 const {accountClient,calls}=setup({orders:[normal,{instId:proposal.instrumentId,ordId:"20001"}],
  algoRows:{conditional:[algo("conditional")],oco:[algo("oco","30002")]}});
 const result=await collectOkxDemoPendingOrderEvidence({accountClient,proposal,parentOrder,childEvidence});
 assert.equal(result.verified,true);assert.equal(result.standardPendingCount,2);assert.equal(result.algoPendingCount,2);
 assert.equal(calls.length,9);assert.equal(result.positionReconciled,false);
});
test("rejects unrelated standard pending orders",async()=>{
 const {accountClient}=setup({orders:[normal,{instId:proposal.instrumentId,ordId:"99999"}]});
 await assert.rejects(()=>collectOkxDemoPendingOrderEvidence({accountClient,proposal,parentOrder,childEvidence}),/CONFLICTING_PENDING_STANDARD_ORDER/);
});
test("rejects unrelated pending algo orders",async()=>{
 const {accountClient}=setup({algoRows:{trigger:[{...algo("trigger"),algoClOrdId:"manualAlgo"}]}});
 await assert.rejects(()=>collectOkxDemoPendingOrderEvidence({accountClient,proposal,parentOrder,childEvidence}),/CONFLICTING_PENDING_ALGO_ORDER/);
});
test("rejects incomplete or untrusted pending snapshots",async()=>{
 const {accountClient}=setup({untrustedType:"oco"});
 await assert.rejects(()=>collectOkxDemoPendingOrderEvidence({accountClient,proposal,parentOrder,childEvidence}),/PENDING_ALGO_ORDER_SNAPSHOT_UNTRUSTED/);
 const missing={getPendingOrders:async()=>tagged([])};
 await assert.rejects(()=>collectOkxDemoPendingOrderEvidence({accountClient:missing,proposal,parentOrder,childEvidence}),/PENDING_ORDER_READS_UNAVAILABLE/);
});
