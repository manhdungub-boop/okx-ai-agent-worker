import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveOrderReconciler } from "../src/okx-live-order-reconciler.js";

const now=1800000000000;
const proposal={
 mode:"live",product:"SWAP",instrumentId:"BTC-USDT-SWAP",direction:"long",side:"long",
 clientOrderId:"liveOrder0001",algoClientOrderId:"liveProtect0001",
 contractValue:"0.0001",sz:"1",px:"50000",
 tpTriggerPx:"52000",slTriggerPx:"49000"
};
const tagged=data=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data});
const riskState=(overrides={})=>({
 mode:"live",readOnly:true,source:"OKX_LIVE_RECONCILIATION",
 accountSnapshotTimestamp:now,openPositions:[],positionRisk:[],...overrides
});
function setup({order,algo=[],childOrders=[{instId:proposal.instrumentId,ordId:"child-1",state:"live",side:"sell",tdMode:"isolated",posSide:"net",reduceOnly:"true",sz:"1",accFillSz:"0"}],history=[],state=riskState(),orderRows=[order],recordedState=null,recordedFrozen=false}={}){
 const calls={risk:0,recorded:[],frozen:[],deferred:[],historyLookups:0};
 const ledger={
  async getIntent(){return {intent_id:"intent-1",state:"UNKNOWN",proposal};},
  async recordReconcilation(input){calls.recorded.push(input);return {intentId:"intent-1",state:recordedState||input.observation.state,scopeFrozen:recordedFrozen};},
  async freezeScope(input){calls.frozen.push(input;return {frozen:true};},
  async deferReconcilation(input){calls.deferred.push(input;return {nextReconcileAt:input.now+input.retryAfterMs};}
 };
 const accountClient={
  async getOrderByClientId(instId,clOrdId){assert.equal(instId,proposal.instrumentId);assert.equal(clOrdId,proposal.clientOrderId);return tagged(orderRowp);},
  async getAlgoOrderByClientId(id){assert.equal(id,proposal.algoClientOrderId);return tagged(algo);},
  async getOrderById(instId,ordId){assert.equal(instId,proposal.instrumentId);return tagged(childOrders.filter(item=>item.ordId===ordId));},
  async getPositionsHistory(instId){assert.equal(instId,proposal.instrumentId);calls.historyLookups=(calls.historyLookups||0)+1;return tagged(history);}
 };
 const reconciler=createOkxLiveOrderReconciler({
  mode:"live",accountClient,ledger,getRiskState:async()=>{calls.risk++;return state;},
  clock:()=>now,maxSnapshotAgeMs:5000
 });
 return {reconciler,calls};
}
const liveOrder={instId:proposal.instrumentId,clOrdId:proposal.clientOrderId,ordId:"ord-1",
 side:"buy",tdMode:"isolated",ordType:"limit",sz:"1",px:"50000",accFillSz:"0",avgPx:"0",state:"live",
 cTime:String(now-2000),uTime:String(now-1000)};
const filledOrder={...liveOrder,accFillSz:"1","avgPx:"50000",state:"filled"};
const liveAlgo={instId:proposal.instrumentId,algoClOrdId:proposal.algoClientOrderId,state:"effective",ordIdList:["child-1"],
 sz:"1",tpTriggerPx:"52000",slTriggerPx:"49000",tpTriggerPxType:"mark",slTriggerPxType:"mark",tpOrdPx:"-1",slOrdPx:"-1"};

test("reconciles a filled order and verifies protection against a fresh position snapshot",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[liveAlgo],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"FILLED");
 assert.equal(observation.cumulativeFilledNotionalUsdt,5);
 assert.equal(observation.positionNotionalUsdt,5.2);
 assert.equal(observation.reconciledFilledNotionalUsdt,5);
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.protectionVerified,true);
 assert.equal(calls.frozen.length,0);
});

test("matches equivalent TP SL decimal representations returned by OKX",async()=>{
 const algo={...liveAlgo,tpTriggerPx:"52000.0",slTriggerPx:"49000.0"};
 const {reconciler,calls}=setup({order:filledOrder,algo:[algo],state:riskState({
  openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
  positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
 })});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.protectionVerified,true);
 assert.equal(calls.frozen.length,0);
});

test("acknowledged unfilled parent remains reserved without false TP/SL failure",async()=>{
 const {reconciler,calls}=setup({order:liveOrder,algo:[]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"ACKNOWLEDGED");
 assert.equal(observation.cumulativeFilledNotionalUsdt,0);
 assert.equal(observation.remainingOrderNotionalUsdt,5);
 assert.equal(observation.protectionVerified,false);
 assert.equal(observation.positionReconciled,true);
 assert.equal(calls.frozen.length,0);
});

test("reconciles a partially reduced same-side position when the remaining quantity stays protected",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[m®ιάjΧ