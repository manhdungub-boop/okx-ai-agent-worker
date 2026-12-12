import test from "node:test";
import assert from "node:assert/strict";
import { collectOkxDemoChildFillEvidence } from "../src/okx-demo-child-fill-collector.js";

const proposal = {
  mode:"demo", product:"SWAP", instrumentId:"BTC-USDT-SWAP",
  direction:"long", clientOrderId:"parent0001", algoClientOrderId:"protect0001"
};
const algo = {
  instId:proposal.instrumentId, algoClOrdId:proposal.algoClientOrderId,
  algoId:"10001", state:"effective", cTime:"1800000000000",
  uTime:"1800000001000", ordIdList:["20001","20002"]
};
function child(ordId, filled) {
  return {
    instId:proposal.instrumentId, ordId, algoId:algo.algoId,
    algoClOrdId:proposal.algoClientOrderId, source:"7", side:"sell",
    posSide:"long", tdMode:"isolated", state:"filled",
    cTime:"1800000001000", uTime:"1800000002000",
    sz:filled, accFillSz:filled
  };
}
function fill(ordId, tradeId, billId, size) {
  return {
    instId:proposal.instrumentId, ordId, side:"sell", posSide:"long",
    tradeId, fillTime:"1800000002000", fee:"-0.01", feeCcy:"USDT",
    fillPnl:"1", fillSz:size, fillPx:"101", billId
  };
}
function tagged(data) {
  return {mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data};
}
function clientFor({pagesByOrder = {}, orders=[child("20001","0.4"),child("20002","0.6")], algoRow=algo}={}) {
  const calls=[];
  return {
    calls,
    client:{
      async getAlgoOrderByClientId(id) {
        calls.push(["algo",id]); return tagged([algoRow]);
      },
      async getOrderById(instId,id) {
        calls.push(["order",instId,id]);
        const row=orders.find(x=>x.ordId===id);
        return tagged(row?[row]:[]);
      },
      async getFillsHistory({instId,ordId,after,limit}) {
        calls.push(["fills",ordId,after??null,limit]);
        const pages=pagesByOrder[ordId]??[];
        const index=calls.filter(call=>call[0]==="fills"&&call[1]===ordId).length-1;
        return tagged(pages[index]??[]);
      }
    }
  };
}
const input = {
  proposal, parentFilledSize:"1", observedAt:1800000003000,
  pageLimit:2, maxPagesPerChild:5
};

test("collects and validates every linked child order and its complete fills",async()=>{
  const {client,calls}=clientFor({pagesByOrder:{
    "20001":[
      [fill("20001","30001","9003","0.1"),fill("20001","30003","9002","0.1")],
      [fill("20001","30004","9001","0.2")]
    ],
    "20002":[[fill("20002","30002","8001","0.6")]]
  }});
  const result=await collectOkxDemoChildFillEvidence({accountClient:client,...input});
  assert.equal(result.verified,true);
  assert.equal(result.totalExitSize,"1");
  assert.equal(result.remainingContracts,"0");
  assert.equal(result.positionReconciled,false);
  assert.equal(result.pagination["20001"].complete,true);
  assert.equal(result.pagination["20001"].pagesFetched,2);
  assert.deepEqual(calls.filter(x=>x[0]==="fills"&&x[1]==="20001").map(x=>x[2]),[null,"9002"]);
  assert.equal(calls.filter(x=>x[0]==="order").length,2);
});

test("accepts an effective attached algo before any child order is triggered",async()=>{
  const empty={...algo,ordIdList:[]};
  const {client,calls}=clientFor({algoRow:empty});
  const result=await collectOkxDemoChildFillEvidence({accountClient:client,...input});
  assert.equal(result.verified,true);
  assert.equal(result.childOrderCount,0);
  assert.equal(result.totalExitSize,"0");
  assert.equal(result.remainingContracts,input.parentFilledSize);
  assert.equal(calls.filter(x=>x[0]==="order").length,0);
});

test("fails closed when any child order lookup is missing",async()=>{
  const {client}=clientFor({orders:[child("20001","0.4")]});
  await assert.rejects(()=>collectOkxDemoChildFillEvidence({accountClient:client,...input}),/CHILD_ORDER_LOOKUP_UNAVAILABLE/);
});

test("fails closed when fill pagination does not reach a short terminal page",async()=>{
  const rows=[fill("20001","30001","9002","0.2"),fill("20001","30003","9001","0.2")];
  const {client}=clientFor({pagesByOrder:{
    "20001":[rows,rows,rows],
    "20002":[[fill("20002","30002","8001","0.6")]]
  }});
  await assert.rejects(()=>collectOkxDemoChildFillEvidence({
    accountClient:client,...input,pageLimit:2,maxPagesPerChild:1
  }),/CHILD_FILL_HISTORY_PAGE_LIMIT_REACHED/);
});

test("rejects untrusted account-client responses",async()=>{
  const {client}=clientFor();
  client.getAlgoOrderByClientId=async()=>({mode:"live",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data:[algo]});
  await assert.rejects(()=>collectOkxDemoChildFillEvidence({accountClient:client,...input}),/CHILD_ALGO_LOOKUP_UNAVAILABLE/);
});

test("rejects missing client capabilities and invalid limits",async()=>{
  await assert.rejects(()=>collectOkxDemoChildFillEvidence({accountClient:{},...input}),/INVALID_CHILD_FILL_ACCOUNT_CLIENT/);
  const {client}=clientFor();
  await assert.rejects(()=>collectOkxDemoChildFillEvidence({
    accountClient:client,...input,pageLimit:101
  }),/INVALID_CHILD_FILL_COLLECTION_LIMIT/);
});
