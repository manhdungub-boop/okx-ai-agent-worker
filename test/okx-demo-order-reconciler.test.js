import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoOrderReconciler } from "../src/okx-demo-order-reconciler.js";

const now=1800000000000;
const proposal={
 mode:"demo",product:"SWAP",instrumentId:"BTC-USDT-SWAP",direction:"long",side:"long",
 clientOrderId:"demoOrder0001",algoClientOrderId:"demoProtect0001",
 contractValue:"0.0001",sz:"1",px:"50000",
 tpTriggerPx:"52000",slTriggerPx:"49000"
};
const tagged=data=>({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data});
const riskState=(overrides={})=>({
 mode:"demo",readOnly:true,source:"OKX_DEMO_RECONCILIATION",
 accountSnapshotTimestamp:now,openPositions:[],positionRisk:[],...overrides
});
function setup({order,algo=[],history=[],state=riskState(),orderRows=[order],recordedState=null,recordedFrozen=false,evidenceOverride=null}={}){
 const calls={risk:0,recorded:[],frozen:[],deferred:[],historyLookups:0};
 const ledger={
  async getIntent(){return {intent_id:"intent-1",state:"UNKNOWN",proposal,
   risk_snapshot_json:JSON.stringify({observedAt:now-3000,openPositions:[]})};},
  async recordReconciliation(input){calls.recorded.push(input);return {intentId:"intent-1",state:recordedState||input.observation.state,scopeFrozen:recordedFrozen};},
  async freezeScope(input){calls.frozen.push(input);return {frozen:true};},
  async deferReconciliation(input){calls.deferred.push(input);return {nextReconcileAt:input.now+input.retryAfterMs};}
 };
 const accountClient={
  async getOrderByClientId(instId,clOrdId){assert.equal(instId,proposal.instrumentId);assert.equal(clOrdId,proposal.clientOrderId);return tagged(orderRows);},
  async getAlgoOrderByClientId(id){assert.equal(id,proposal.algoClientOrderId);return tagged(algo);},
  async getPositionsHistory(instId){assert.equal(instId,proposal.instrumentId);calls.historyLookups=(calls.historyLookups||0)+1;return tagged(history);}
 };
 const collectEvidence=async({parentOrder})=>evidenceOverride||({verified:true,
  activity:{verified:true,historyComplete:true,remainingContracts:parentOrder.accFillSz,
   totalExitSize:"0",uniqueTradeCount:parentOrder.accFillSz==="0"?0:1},
  pending:{verified:true,standardPendingCount:parentOrder.state==="live"?1:0,algoPendingCount:0}});
 const reconciler=createOkxDemoOrderReconciler({
  mode:"demo",accountClient,ledger,collectEvidence,getRiskState:async()=>{calls.risk++;return state;},
  clock:()=>now,maxSnapshotAgeMs:5000
 });
 return {reconciler,calls};
}
const liveOrder={instId:proposal.instrumentId,clOrdId:proposal.clientOrderId,ordId:"ord-1",
 side:"buy",posSide:"long",reduceOnly:"false",tdMode:"isolated",ordType:"limit",sz:"1",px:"50000",accFillSz:"0",avgPx:"0",state:"live",
 cTime:String(now-2000),uTime:String(now-1000)};
const filledOrder={...liveOrder,accFillSz:"1",avgPx:"50000",state:"filled"};
const liveAlgo={instId:proposal.instrumentId,algoClOrdId:proposal.algoClientOrderId,state:"effective",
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

test("freezes a smaller remaining position until TP/SL child fills are attributed",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[{...liveAlgo,sz:"0.5"}],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:2.6,marginUsdt:1.3}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"0.5"}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_QUANTITY_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});
test("partial fill without active protection is recorded for fail-closed freeze",async()=>{
 const order={...liveOrder,accFillSz:"0.4",avgPx:"50000",state:"partially_filled"};
 const {reconciler,calls}=setup({
  order,algo:[],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:2.1,marginUsdt:1.05}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:0.4}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"PARTIALLY_FILLED");
 assert.equal(observation.cumulativeFilledNotionalUsdt,2);
 assert.equal(observation.remainingOrderNotionalUsdt,3);
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.protectionVerified,false);
});



test("position snapshot predating exchange order update cannot reconcile a fill",async()=>{
 const order={...filledOrder,cTime:String(now-2000),uTime:String(now-1000)};
 const {reconciler,calls}=setup({order,algo:[liveAlgo],state:riskState({
  accountSnapshotTimestamp:now-1500,
  openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
  positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
 })});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.positionReconciled,false);
 assert.equal(observation.reconciledFilledNotionalUsdt,0);
 assert.equal(observation.exchangeOrderUpdatedAt,now-1000);
 assert.equal(observation.accountSnapshotAt,now-1500);
});

test("freezes a flat position after parent fills until exact close fills are attributed",async()=>{
 const order={...filledOrder,state:"canceled",accFillSz:"1",avgPx:"50000",
  cTime:String(now-2000),uTime:String(now-1000)};
 const history=[{instId:proposal.instrumentId,posSide:"long",mgnMode:"isolated",
  pos:"1",cTime:String(now-1500),uTime:String(now-500)}];
 const {reconciler,calls}=setup({order,history,state:riskState()});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_QUANTITY_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.historyLookups,0);
 assert.equal(calls.frozen.length,1);
});

test("flat position mismatch freezes before ledger reconciliation can release reservation",async()=>{
 const {reconciler,calls}=setup({
  order:{...filledOrder,state:"canceled",accFillSz:"1",avgPx:"50000"},
  recordedState:"PROTECTION_FAILED",recordedFrozen:true
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(calls.recorded.length,0);
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_QUANTITY_MISMATCH");
 assert.equal(result.scopeFrozen,true);
});

test("a partially filled unprotected ledger state is surfaced as attention required",async()=>{
 const {reconciler,calls}=setup({
  order:{...liveOrder,accFillSz:"0.4",avgPx:"50000",state:"partially_filled"},
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:2.1,marginUsdt:1.05}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"0.4"}]
  }),
  recordedState:"PARTIALLY_FILLED_UNPROTECTED",recordedFrozen:true
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(calls.recorded.length,1);
 assert.equal(calls.recorded[0].observation.protectionVerified,false);
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.state,"PARTIALLY_FILLED_UNPROTECTED");
 assert.equal(result.scopeFrozen,true);
});

test("one missing order lookup remains UNKNOWN and does not release the reservation",async()=>{
 const {reconciler,calls}=setup({order:null,orderRows:[]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ORDER_NOT_FOUND_UNRESOLVED");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,0);
 assert.equal(calls.deferred.length,1);
 assert.equal(calls.deferred[0].reason,"ORDER_LOOKUP_NOT_FOUND");
 assert.equal(calls.risk,0);
});

test("exchange or risk-state mismatch freezes the entire account scope",async()=>{
 const {reconciler,calls}=setup({
  order:{...filledOrder,side:"sell"},
  algo:[liveAlgo]
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(calls.recorded.length,0);
 assert.deepEqual(calls.frozen,[{intentId:"intent-1",reason:"RECONCILIATION_FAILED",now}]);
});

test("freezes a larger aggregate same-side position instead of attributing it to this intent",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[liveAlgo],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:7.5,marginUsdt:3.75}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1.5"}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_QUANTITY_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes when parent order position side does not match the approved direction",async()=>{
 const {reconciler,calls}=setup({order:{...filledOrder,posSide:"short"}});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"EXCHANGE_ORDER_DOES_NOT_MATCH_APPROVED_INTENT");
 assert.equal(calls.frozen.length,1);
});
test("freezes when the parent entry order is unexpectedly reduce-only",async()=>{
 const {reconciler,calls}=setup({order:{...filledOrder,reduceOnly:"true"}});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"EXCHANGE_ORDER_DOES_NOT_MATCH_APPROVED_INTENT");
 assert.equal(calls.frozen.length,1);
});
test("rejects invalid mode and incomplete dependencies",()=>{
 assert.throws(()=>createOkxDemoOrderReconciler({mode:"live"}),/DEMO_MODE_REQUIRED/);
});


test("freezes when the persisted pre-entry flat-position baseline is missing",async()=>{
 const {reconciler,calls}=setup({order:filledOrder});
 const original= calls;
 // Replace the fixture ledger's baseline through a focused wrapper.
 const invalidBaselineReconciler=createOkxDemoOrderReconciler({
  mode:"demo",
  accountClient:{
   async getOrderByClientId(){return tagged([filledOrder]);},
   async getAlgoOrderByClientId(){return tagged([liveAlgo]);},
   async getPositionsHistory(){return tagged([]);}
  },
  ledger:{
   async getIntent(){return {intent_id:"intent-1",state:"UNKNOWN",proposal,risk_snapshot_json:"{}"};},
   async freezeScope(input){original.frozen.push(input);},
   async recordReconciliation(input){original.recorded.push(input);},
   async deferReconciliation(input){original.deferred.push(input);}
  },
  collectEvidence:async()=>({verified:true,activity:{verified:true,historyComplete:true,remainingContracts:"1",totalExitSize:"0",uniqueTradeCount:1},pending:{verified:true,standardPendingCount:0,algoPendingCount:0}}),
  getRiskState:async()=>riskState(),clock:()=>now,maxSnapshotAgeMs:5000
 });
 const result=await invalidBaselineReconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"PRE_ENTRY_FLAT_POSITION_BASELINE_REQUIRED");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes when the pre-entry snapshot contains an existing position in the same instrument",async()=>{
 const invalidLedger={
  async getIntent(){return {intent_id:"intent-1",state:"UNKNOWN",proposal,
   risk_snapshot_json:JSON.stringify({observedAt:now-3000,openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:10}]})};},
  async freezeScope(input){calls.frozen.push(input);},
  async recordReconciliation(input){calls.recorded.push(input);},
  async deferReconciliation(input){calls.deferred.push(input);}
 };
 const calls={recorded:[],frozen:[],deferred:[]};
 const reconciler=createOkxDemoOrderReconciler({mode:"demo",accountClient:{
  async getOrderByClientId(){return tagged([filledOrder]);},
  async getAlgoOrderByClientId(){return tagged([liveAlgo]);},
   async getPositionsHistory(){return tagged([]);}
 },ledger:invalidLedger,collectEvidence:async()=>({verified:true,activity:{verified:true,historyComplete:true,remainingContracts:"1",totalExitSize:"0",uniqueTradeCount:1},pending:{verified:true,standardPendingCount:0,algoPendingCount:0}}),getRiskState:async()=>riskState(),clock:()=>now,maxSnapshotAgeMs:5000});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"PRE_ENTRY_FLAT_POSITION_BASELINE_REQUIRED");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("reconciles a partial TP/SL exit only when attributed exit evidence matches fresh remaining position",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[{...liveAlgo,sz:"0.6"}],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:3.12,marginUsdt:1.56}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"0.6"}]
  }),
  evidenceOverride:{verified:true,activity:{verified:true,historyComplete:true,remainingContracts:"0.6",
   totalExitSize:"0.4",uniqueTradeCount:2},pending:{verified:true,standardPendingCount:0,algoPendingCount:1}}
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.expectedRemainingContracts,"0.6");
 assert.equal(calls.recorded[0].observation.attributedExitSize,"0.4");
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
});

test("reconciles a fully exited parent only with complete close attribution and fresh flat snapshot",async()=>{
 const closed={...filledOrder,state:"canceled",accFillSz:"1",avgPx:"50000",uTime:String(now-500)};
 const {reconciler,calls}=setup({
  order:closed,algo:[],
  state:riskState({accountSnapshotTimestamp:now,openPositions:[],positionRisk:[]}),
  evidenceOverride:{verified:true,activity:{verified:true,historyComplete:true,remainingContracts:"0",
   totalExitSize:"1",uniqueTradeCount:2},pending:{verified:true,standardPendingCount:0,algoPendingCount:0}}
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.expectedRemainingContracts,"0");
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
});

test("freezes when attributed exits do not match the observed remaining position",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[liveAlgo],
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]}),
  evidenceOverride:{verified:true,activity:{verified:true,historyComplete:true,remainingContracts:"0.5",
   totalExitSize:"0.5",uniqueTradeCount:2},pending:{verified:true,standardPendingCount:0,algoPendingCount:1}}
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_QUANTITY_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});
