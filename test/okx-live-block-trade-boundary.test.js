import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveOrderReconciler } from "../src/okx-live-order-reconciler.js";

const now=1800000000000;
const proposal={mode:"live",product:"SWAP",positionMode:"long_short_mode",instrumentId:"BTC-USDT-SWAP",direction:"long",side:"long",clientOrderId:"liveOrder0001",algoClientOrderId:"liveProtect0001",contractValue:"0.0001",sz:"1",px:"50000",tpTriggerPx:"52000",slTriggerPx:"49000"};
const tagged=data=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data});
const liveOrder={instId:proposal.instrumentId,clOrdId:proposal.clientOrderId,ordId:"123456",side:"buy",posSide:"long",tdMode:"isolated",ordType:"limit",attachAlgoClOrdId:proposal.algoClientOrderId,sz:"1",px:"50000",accFillSz:"1",avgPx:"50000",state:"filled",cTime:String(now-2000),uTime:String(now-1000)};
const liveAlgo={instType:"SWAP",instId:proposal.instrumentId,ordType:"oco",algoClOrdId:proposal.algoClientOrderId,state:"live",ordIdList:[],cTime:String(now-2000),uTime:String(now-1000),side:"sell",posSide:"long",tdMode:"isolated",sz:"1",tpTriggerPx:"52000",slTriggerPx:"49000",tpTriggerPxType:"mark",slTriggerPxType:"mark",tpOrdPx:"-1",slOrdPx:"-1"};

test("ignores an unattributable block trade older than the parent order creation boundary",async()=>{
  const fills=[
    {instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"parent-trade",ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1999)},
    {instType:"SWAP",instId:proposal.instrumentId,billId:"8000",tradeId:"older-block-trade",ordId:"",side:"buy",posSide:"long",fillSz:"0.1",fillPx:"50000",ts:String(now-3000)}
  ];
  const calls={fillHistory:0,recorded:[],frozen:[]};
  const ledger={async getIntent(){return {intent_id:"intent-1",state:"UNKNOWN",proposal};},async recordReconciliation(input){calls.recorded.push(input);return {intentId:"intent-1",state:input.observation.state,scopeFrozen:false};},async freezeScope(input){calls.frozen.push(input);return {frozen:true};},async deferReconciliation(){return {nextReconcileAt:now+15000};}};
  const accountClient={
    async getOrderByClientId(){return tagged([liveOrder]);},
    async getFillsHistory(){calls.fillHistory++;return tagged(fills);},
    async getAlgoOrderByClientId(){return tagged([liveAlgo]);},
    async getOrderById(){return tagged([{instId:proposal.instrumentId,ordId:"234567",state:"live",side:"sell",tdMode:"isolated",posSide:"net",reduceOnly:"true",sz:"1",accFillSz:"0"}]);},
    async getPositionsHistory(){return tagged([]);}
  };
  const reconciler=createOkxLiveOrderReconciler({mode:"live",accountClient,ledger,getRiskState:async()=>({mode:"live",readOnly:true,source:"OKX_LIVE_RECONCILIATION",accountSnapshotTimestamp:now,openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1",markPrice:50000}]}),clock:()=>now,maxSnapshotAgeMs:5000});
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"RECONCILED");
  assert.equal(calls.fillHistory,1);
  assert.equal(calls.recorded.length,1);
  assert.equal(calls.frozen.length,0);
});
