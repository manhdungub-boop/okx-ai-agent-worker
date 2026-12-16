import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveOrderReconciler } from "../src/okx-live-order-reconciler.js";

const now=1800000000000;
const proposal={
 mode:"live",product:"SWAP",positionMode:"long_short_mode",instrumentId:"BTC-USDT-SWAP",direction:"long",side:"long",
 clientOrderId:"liveOrder0001",algoClientOrderId:"liveProtect0001",
 contractValue:"0.0001",sz:"1",px:"50000",
 tpTriggerPx:"52000",slTriggerPx:"49000"
};
const tagged=data=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data});
const riskState=(overrides={})=>{
 const state={mode:"live",readOnly:true,source:"OKX_LIVE_RECONCILIATION",
  accountSnapshotTimestamp:now,openPositions:[],positionRisk:[],...overrides};
 state.positionRisk=state.positionRisk.map(item=>({markPrice:50000,...item}));
 return state;
};
function setup({order,algo=[],algoReads,algoError,parentOrderError,childOrders=[{instId:proposal.instrumentId,ordId:"234567",state:"live",side:"sell",tdMode:"isolated",posSide:"net",reduceOnly:"true",sz:"1",accFillSz:"0"}],childOrderReads,history=[],fillsHistory,fillsPages,state=riskState(),orderRows=[order],recordedState=null,recordedFrozen=false,clock:clockOverride,proposal:proposalOverride=proposal}={}){
 const activeProposal=proposalOverride;
 const calls={risk:0,recorded:[],frozen:[],deferred:[],historyLookups:0,fillHistoryLookups:0,orderLookups:0,algoLookups:0};
 const ledger={
  async getIntent(){return {intent_id:"intent-1",state:"UNKNOWN",proposal:activeProposal};},
  async recordReconciliation(input){calls.recorded.push(input);return {intentId:"intent-1",state:recordedState||input.observation.state,scopeFrozen:recordedFrozen};},
  async freezeScope(input){calls.frozen.push(input);return {frozen:true};},
  async getFreeze(){return {frozen:recordedFrozen};},
  async deferReconciliation(input){calls.deferred.push(input);return {nextReconcileAt:input.now+input.retryAfterMs};}
 };
 const parentFills=(orderRows||[]).filter(row=>row&&Number(row.accFillSz)>0).map((row,index)=>({
  instType:"SWAP",instId:activeProposal.instrumentId,billId:String(8000-index),tradeId:"parent-trade-"+index,
  ordId:row.ordId,clOrdId:activeProposal.clientOrderId,side:row.side,posSide:row.posSide,
  fillSz:row.accFillSz,fillPx:row.avgPx,ts:String(Number(row.cTime)+1)
 }));
 const childFills=(childOrders||[]).filter(row=>row&&Number(row.accFillSz)>0).map((row,index)=>({
  instType:"SWAP",instId:activeProposal.instrumentId,billId:String(9000-index),tradeId:"child-trade-"+index,
  ordId:row.ordId,clOrdId:row.clOrdId,side:row.side,posSide:row.posSide,
  fillSz:row.accFillSz,fillPx:"51000",ts:String(Number(row.cTime||now-900)+1)
 }));
 const defaultFillHistory=[...childFills,...parentFills];
 const accountClient={
  async getFillsHistory({instId,after,limit}){assert.equal(instId,activeProposal.instrumentId);assert.equal(limit,100);calls.fillHistoryLookups++;if(fillsPages){const page=fillsPages[calls.fillHistoryLookups-1]||[];if(calls.fillHistoryLookups>1)assert.equal(after,fillsPages[calls.fillHistoryLookups-2].at(-1)?.billId);return tagged(page);}return tagged(fillsHistory===undefined?defaultFillHistory:fillsHistory);},
  async getOrderByClientId(instId,clOrdId){assert.equal(instId,activeProposal.instrumentId);assert.equal(clOrdId,activeProposal.clientOrderId);calls.orderLookups++;if(parentOrderError)throw new Error(parentOrderError);const rows=Array.isArray(orderRows[0])?orderRows[Math.min(calls.orderLookups-1,orderRows.length-1)]:orderRows;return tagged(rows);},
  async getAlgoOrderByClientId(id){assert.equal(id,activeProposal.algoClientOrderId);calls.algoLookups++;if(algoError)throw new Error(algoError);const rows=algoReads?algoReads[Math.min(calls.algoLookups-1,algoReads.length-1)]:algo;return tagged(rows);},
  async getOrderById(instId,ordId){assert.equal(instId,activeProposal.instrumentId);calls.childOrderLookups=(calls.childOrderLookups||0)+1;const rows=childOrderReads?childOrderReads[Math.min(calls.childOrderLookups-1,childOrderReads.length-1)]:childOrders;return tagged(rows.filter(item=>item.ordId===ordId));},
  async getPositionsHistory(instId){assert.equal(instId,activeProposal.instrumentId);calls.historyLookups=(calls.historyLookups||0)+1;return tagged(history);}
 };
 const reconciler=createOkxLiveOrderReconciler({
  mode:"live",accountClient,ledger,getRiskState:async()=>{calls.risk++;return state;},
  clock:clockOverride||(()=>now),maxSnapshotAgeMs:5000
 });
 return {reconciler,calls};
}
const liveOrder={instId:proposal.instrumentId,clOrdId:proposal.clientOrderId,ordId:"123456",
 side:"buy",posSide:"long",tdMode:"isolated",ordType:"limit",attachAlgoClOrdId:proposal.algoClientOrderId,sz:"1",px:"50000",accFillSz:"0",avgPx:"0",state:"live",
 cTime:String(now-2000),uTime:String(now-1000)};
const filledOrder={...liveOrder,accFillSz:"1",avgPx:"50000",state:"filled"};
const liveAlgo={instType:"SWAP",instId:proposal.instrumentId,ordType:"oco",algoClOrdId:proposal.algoClientOrderId,state:"live",ordIdList:[],
 cTime:String(now-2000),uTime:String(now-1000),
 side:"sell",posSide:"long",tdMode:"isolated",sz:"1",tpTriggerPx:"52000",slTriggerPx:"49000",tpTriggerPxType:"mark",slTriggerPxType:"mark",tpOrdPx:"-1",slOrdPx:"-1"};

test("freezes when exchange order position side differs from the approved hedge side",async()=>{
 const {reconciler,calls}=setup({order:{...filledOrder,posSide:"short"},algo:[liveAlgo]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"EXCHANGE_ORDER_POSITION_SIDE_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes when OKX omits the attached TP/SL client ID from the parent order",async()=>{
 const order={...filledOrder}; delete order.attachAlgoClOrdId;
 const {reconciler,calls}=setup({order,algo:[liveAlgo]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"EXCHANGE_ORDER_PROTECTION_LINK_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});


test("does not verify an attached algo unless OKX reports a SWAP OCO",async()=>{
 for(const algo of [
  {...liveAlgo,instType:"SPOT"},
  {...liveAlgo,ordType:"conditional"}
 ]){
  const {reconciler,calls}=setup({
   order:filledOrder,algo:[algo],recordedState:"PROTECTION_FAILED",recordedFrozen:true,
   state:riskState({
    openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
    positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]
   })
  });
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"ATTENTION_REQUIRED");
  assert.equal(result.observation.protectionVerified,false);
  assert.equal(calls.recorded.length,1);
  assert.equal(calls.recorded[0].observation.protectionVerified,false);
 }
});

test("does not verify attached TP/SL with a mismatched side, position side or margin mode",async()=>{
 for(const algo of [
  {...liveAlgo,side:"buy"},
  {...liveAlgo,posSide:"short"},
  {...liveAlgo,tdMode:"cross"}
 ]){
  const {reconciler,calls}=setup({
   order:filledOrder,algo:[algo],recordedState:"PROTECTION_FAILED",
   state:riskState({
    openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
    positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]
   })
  });
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"ATTENTION_REQUIRED");
  assert.equal(result.observation.protectionVerified,false);
  assert.equal(calls.recorded.length,1);
  assert.equal(calls.recorded[0].observation.protectionVerified,false);
 }
});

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
 assert.equal(observation.positionNotionalUsdt,5);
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

test("defers a confirmed missing parent order instead of freezing the account",async()=>{
 const {reconciler,calls}=setup({parentOrderError:"OKX_LIVE_API_ERROR_51603"});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ORDER_NOT_FOUND_UNRESOLVED");
 assert.equal(calls.deferred.length,1);
 assert.equal(calls.deferred[0].reason,"PARENT_ORDER_NOT_FOUND");
 assert.equal(calls.frozen.length,0);
 assert.equal(calls.risk,0);
});

test("treats only confirmed OKX 51603 as an absent attached algo for canceled orders",async()=>{
 const {reconciler,calls}=setup({order:{...liveOrder,state:"canceled"},algoError:"OKX_LIVE_API_ERROR_51603"});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.algoLookups,1);
 assert.equal(calls.recorded.length,1);
 assert.equal(calls.recorded[0].observation.state,"CANCELED");
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
 assert.equal(calls.frozen.length,0);
});

test("keeps non-51603 attached-algo read failures fail-closed",async()=>{
 const {reconciler,calls}=setup({order:{...liveOrder,state:"canceled"},algoError:"OKX_LIVE_API_ERROR_50013"});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"OKX_LIVE_API_ERROR_50013");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("reports zero residual contracts for an unfilled canceled terminal parent",async()=>{
 const {reconciler,calls}=setup({order:{...liveOrder,state:"canceled"},algo:[]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"CANCELED");
 assert.equal(observation.filledSize,"0");
 assert.equal(observation.remainingSize,"0");
 assert.equal(observation.remainingOrderNotionalUsdt,0);
 assert.equal(observation.parentTerminal,true);
 assert.equal(observation.positionReconciled,true);
 assert.equal(calls.frozen.length,0);
});

test("freezes when same-side position exceeds this intent's cumulative fills",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[{...liveAlgo,sz:"1.5"}],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:7.5,marginUsdt:3.75}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1.5"}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.scopeFrozen,true);
 assert.equal(result.reason,"POSITION_QUANTITY_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
 assert.equal(calls.frozen[0].reason,"RECONCILIATION_FAILED");
});

test("freezes a smaller remaining position even when TP/SL matches that smaller size",async()=>{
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
test("live OCO with spawned child order IDs is not verified as ongoing protection",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[{...liveAlgo,ordIdList:["234567"]}],
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]})
 });
 await reconciler.reconcileIntent("intent-1");
 assert.equal(calls.recorded[0].observation.protectionVerified,false);
});


test("freezes when the position snapshot expires during the final OCO child reread",async()=>{
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",
  cTime:String(now-5000),uTime:String(now-4600),state:"live",side:"sell",tdMode:"isolated",
  posSide:"long",sz:"1",accFillSz:"0"};
 const {reconciler,calls}=setup({
  order:{...filledOrder,cTime:String(now-6000),uTime:String(now-5500)},
  algo:[{...liveAlgo,cTime:String(now-5000),uTime:String(now-4700),state:"effective",actualSide:"tp",ordIdList:["234567"]}],
  childOrders:[child],childOrderReads:[[child],[child]],
  state:riskState({
   accountSnapshotTimestamp:now-4500,
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]
  }),
  clock:()=>calls.childOrderLookups>=2?now+1000:now
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"FRESH_RECONCILED_POSITION_STATE_REQUIRED");
 assert.equal(calls.childOrderLookups,2);
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});
test("freezes when an OCO child changes after verification or loses strict snapshot ordering before commit",async()=>{
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",
  cTime:String(now-1000),uTime:String(now-500),state:"live",side:"sell",tdMode:"isolated",
  posSide:"long",sz:"1",accFillSz:"0"};
 for(const changed of [
  {...child,uTime:String(now-100),state:"canceled"},
  {...child,uTime:String(now),state:"live"}
 ]){
  const {reconciler,calls}=setup({
   order:filledOrder,
   algo:[{...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]}],
   childOrders:[child],childOrderReads:[[child],[changed]],
   state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
    positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]})
  });
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"ATTENTION_REQUIRED");
  assert.equal(result.reason,changed.uTime===String(now)?"OCO_CHILD_SNAPSHOT_ORDER_UNPROVEN":"OCO_CHILD_CHANGED_DURING_RECONCILIATION");
  assert.equal(calls.childOrderLookups,2);
  assert.equal(calls.recorded.length,0);
  assert.equal(calls.frozen.length,1);
 }
});

test("freezes when the attached OCO parent is amended after child verification",async()=>{
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",
  cTime:String(now-1000),uTime:String(now-500),state:"live",side:"sell",tdMode:"isolated",
  posSide:"long",sz:"1",accFillSz:"0"};
 const initialAlgo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]};
 const amendedAlgo={...initialAlgo,slTriggerPx:"48000",uTime:String(now-100)};
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[initialAlgo],algoReads:[[initialAlgo],[amendedAlgo]],
  childOrders:[child],childOrderReads:[[child],[child]],
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]})
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"OCO_PARENT_CHANGED_DURING_RECONCILIATION");
 assert.equal(calls.childOrderLookups,2);
 assert.equal(calls.algoLookups,2);
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("effective OCO with a canceled child and no active residual protection freezes",async()=>{
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",cTime:String(now-1000),uTime:String(now-500),
  state:"canceled",side:"sell",tdMode:"isolated",posSide:"long",sz:"1",accFillSz:"0"};
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[{...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]}],
  childOrders:[child],
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]})
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"OCO_CHILD_RESIDUAL_NOT_PROTECTED");
 assert.equal(calls.recorded.length,0);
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



test("position snapshot predating or tied with exchange order update cannot reconcile a fill",async()=>{
 const order={...filledOrder,cTime:String(now-2000),uTime:String(now-1000)};
 for(const accountSnapshotTimestamp of [now-1500,now-1000]){
  const {reconciler,calls}=setup({order,algo:[liveAlgo],state:riskState({
   accountSnapshotTimestamp,
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
  })});
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"RECONCILED");
  const observation=calls.recorded[0].observation;
  assert.equal(observation.positionReconciled,false);
  assert.equal(observation.reconciledFilledNotionalUsdt,0);
  assert.equal(observation.exchangeOrderUpdatedAt,now-1000);
  assert.equal(observation.accountSnapshotAt,accountSnapshotTimestamp);
  assert.equal(calls.frozen.length,0);
 }
});

test("unattributed full-close history cannot prove this intent's position is flat",async()=>{
 const order={...filledOrder,state:"canceled",accFillSz:"1",avgPx:"50000",
  cTime:String(now-2000),uTime:String(now-1000)};
 const history=[{instId:proposal.instrumentId,posSide:"long",mgnMode:"isolated",
  pos:"1",cTime:String(now-1500),uTime:String(now-500)}];
 const {reconciler,calls}=setup({order,history,state:riskState()});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_QUANTITY_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
 assert.equal(calls.historyLookups,0);
});

test("a ledger freeze after unresolved filled-position reconciliation is surfaced as attention required",async()=>{
 const {reconciler,calls}=setup({
  order:{...filledOrder,state:"canceled",accFillSz:"1",avgPx:"50000"},
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]
  }),
  recordedState:"PROTECTION_FAILED",recordedFrozen:true
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(calls.recorded.length,1);
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.state,"PROTECTION_FAILED");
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
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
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

test("rejects invalid mode and incomplete dependencies",()=>{
 assert.throws(()=>createOkxLiveOrderReconciler({mode:"demo"}),/LIVE_MODE_REQUIRED/);
});

test("effective OCO verifies one active child covering the residual while its sibling is canceled",async()=>{
 const base={instId:proposal.instrumentId,clOrdId:"childClient0001",source:"7",ordType:"market",isTpLimit:"false",
  algoClOrdId:proposal.algoClientOrderId,cTime:String(now-1000),uTime:String(now-500),
  side:"sell",tdMode:"isolated",posSide:"long",sz:"1",accFillSz:"0"};
 const algo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234568","234569"]};
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[algo],
  childOrders:[
   {...base,ordId:"234568",state:"live"},
   {...base,clOrdId:"childClient0002",ordId:"234569",state:"canceled"}
  ],
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]})
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.protectionVerified,true);
 assert.equal(calls.fillHistoryLookups,1,"parent and both OCO children must share one instrument-history scan");
});

test("attributes a partial TP child fill and verifies the remaining active close quantity",async()=>{
 const triggeredAlgo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]};
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",cTime:String(now-1000),uTime:String(now-500),
  state:"partially_filled",side:"sell",tdMode:"isolated",posSide:"long",sz:"1",accFillSz:"0.4"};
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[triggeredAlgo],childOrders:[child],
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:3.1,marginUsdt:1.55}],positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"0.6"}]})
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.ocoChildAttribution.childFilledSize,"0.4");
 assert.equal(observation.ocoChildAttribution.residualContracts,"0.6");
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.protectionVerified,true);
});



test("attributes a fully filled TP child and accepts a fresh flat position snapshot",async()=>{
 const triggeredAlgo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]};
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",cTime:String(now-1000),uTime:String(now-500),
  state:"filled",side:"sell",tdMode:"isolated",posSide:"long",sz:"1",accFillSz:"1"};
 const {reconciler,calls}=setup({order:filledOrder,algo:[triggeredAlgo],childOrders:[child],state:riskState()});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.ocoChildAttribution.residualContracts,"0");
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
 assert.equal(calls.recorded[0].observation.protectionVerified,false);
});

test("rejects an amended OCO limit exit even when child quantity matches residual exposure",async()=>{
 const triggeredAlgo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]};
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",
  cTime:String(now-1000),uTime:String(now-500),state:"live",side:"sell",tdMode:"isolated",
  posSide:"long",sz:"1",accFillSz:"0"};
 for(const changedAlgo of [{...triggeredAlgo,tpOrdPx:"51900"},{...triggeredAlgo,tpOrdKind:"limit"}]){
  const {reconciler,calls}=setup({order:filledOrder,algo:[changedAlgo],childOrders:[child]});
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"ATTENTION_REQUIRED");
  assert.equal(result.reason,"OCO_TERMS_MISMATCH");
  assert.equal(calls.recorded.length,0);
 }
 const limitChild={...child,ordType:"limit"};
 const {reconciler,calls}=setup({order:filledOrder,algo:[triggeredAlgo],childOrders:[limitChild]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"OCO_CHILD_IDENTITY_INVALID");
 assert.equal(calls.recorded.length,0);
});

test("rejects child timestamps that are reversed or newer than the reconciliation clock",async()=>{
 const triggeredAlgo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]};
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",
  cTime:String(now-1000),uTime:String(now-500),state:"live",side:"sell",tdMode:"isolated",
  posSide:"long",sz:"1",accFillSz:"0"};
 for(const invalid of [
  {...child,uTime:String(now+1)},
  {...child,uTime:String(now-1500)}
 ]){
  const {reconciler,calls}=setup({order:filledOrder,algo:[triggeredAlgo],childOrders:[invalid]});
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"ATTENTION_REQUIRED");
  assert.equal(result.reason,"OCO_CHILD_IDENTITY_INVALID");
  assert.equal(calls.recorded.length,0);
  assert.equal(calls.frozen.length,1);
 }
});

test("freezes when an OCO child update is newer than or tied with the position snapshot",async()=>{
 const triggeredAlgo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]};
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",
  cTime:String(now-1000),uTime:String(now-500),state:"live",side:"sell",tdMode:"isolated",
  posSide:"long",sz:"1",accFillSz:"0"};
 for(const accountSnapshotTimestamp of [now-600,now-500]){
  const {reconciler,calls}=setup({
   order:filledOrder,algo:[triggeredAlgo],childOrders:[child],
   state:riskState({
    accountSnapshotTimestamp,
    openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
    positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]
   })
  });
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"ATTENTION_REQUIRED");
  assert.equal(result.reason,"OCO_CHILD_SNAPSHOT_ORDER_UNPROVEN");
  assert.equal(calls.recorded.length,0);
  assert.equal(calls.frozen.length,1);
 }
});

test("rejects an OCO child order that is not linked to the approved attached algo",async()=>{
 const triggeredAlgo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]};
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:"unrelatedAlgo0001",source:"7",ordType:"market",isTpLimit:"false",cTime:String(now-1000),uTime:String(now-500),
  state:"live",side:"sell",tdMode:"isolated",posSide:"long",sz:"1",accFillSz:"0"};
 const {reconciler,calls}=setup({order:filledOrder,algo:[triggeredAlgo],childOrders:[child]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"OCO_CHILD_IDENTITY_INVALID");
 assert.equal(calls.recorded.length,0);
});

test("rejects an OCO child whose terminal state conflicts with its fill quantity",async()=>{
 const triggeredAlgo={...liveAlgo,state:"effective",actualSide:"tp",ordIdList:["234567"]};
 const child={instId:proposal.instrumentId,ordId:"234567",clOrdId:"childClient0001",
  algoClOrdId:proposal.algoClientOrderId,source:"7",ordType:"market",isTpLimit:"false",cTime:String(now-1000),uTime:String(now-500),
  state:"filled",side:"sell",tdMode:"isolated",posSide:"long",sz:"1",accFillSz:"0.4"};
 const {reconciler,calls}=setup({order:filledOrder,algo:[triggeredAlgo],childOrders:[child]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"OCO_CHILD_STATE_FILL_MISMATCH");
 assert.equal(calls.recorded.length,0);
});

test("reconciles the approved long side when both hedge-mode sides exist for one instrument",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[liveAlgo],
  state:riskState({
   positionMode:"long_short_mode",
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:7.8,marginUsdt:3.9}],
   positionRisk:[
    {instrumentId:proposal.instrumentId,side:"long",contracts:"1"},
    {instrumentId:proposal.instrumentId,side:"short",contracts:"0.5"}
   ]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
 assert.equal(calls.recorded[0].observation.protectionVerified,true);
 assert.equal(calls.recorded[0].observation.positionNotionalUsdt,5);
});

test("reconciles a short intent against the short hedge row, not the long row",async()=>{
 const shortProposal={...proposal,direction:"short",side:"short",clientOrderId:"liveOrder0002",algoClientOrderId:"liveProtect0002",sz:"0.5"};
 const shortOrder={...filledOrder,clOrdId:shortProposal.clientOrderId,side:"sell",posSide:"short",attachAlgoClOrdId:shortProposal.algoClientOrderId,sz:"0.5",accFillSz:"0.5"};
 const shortAlgo={...liveAlgo,algoClOrdId:shortProposal.algoClientOrderId,side:"buy",posSide:"short",sz:"0.5"};
 const {reconciler,calls}=setup({
  proposal:shortProposal,order:shortOrder,algo:[shortAlgo],
  state:riskState({
   positionMode:"long_short_mode",
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:7.8,marginUsdt:3.9}],
   positionRisk:[
    {instrumentId:proposal.instrumentId,side:"long",contracts:"1"},
    {instrumentId:proposal.instrumentId,side:"short",contracts:"0.5"}
   ]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
 assert.equal(calls.recorded[0].observation.protectionVerified,true);
 assert.equal(calls.recorded[0].observation.cumulativeFilledNotionalUsdt,2.5);
 assert.equal(calls.recorded[0].observation.positionNotionalUsdt,2.5);
});


test("an unfilled long intent ignores an unrelated existing short hedge position",async()=>{
 const {reconciler,calls}=setup({
  order:liveOrder,algo:[],
  state:riskState({
   positionMode:"long_short_mode",
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:2.5,marginUsdt:1.25}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"short",contracts:"0.5"}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"ACKNOWLEDGED");
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.positionNotionalUsdt,0);
 assert.equal(observation.protectionVerified,false);
 assert.equal(calls.frozen.length,0);
});

test("freezes on an unrelated fill on the same approved position side",async()=>{
 const fills=[
  {instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"manual-trade",
   ordId:"777777",side:"buy",posSide:"long",fillSz:"0.1",fillPx:"50000",ts:String(now-1500)},
  {instType:"SWAP",instId:proposal.instrumentId,billId:"8000",tradeId:"parent-trade",
   ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
   fillSz:"1",fillPx:"50000",ts:String(now-1999)}
 ];
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:fills,
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.5,marginUsdt:2.75}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1.1"}]})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"UNATTRIBUTED_POSITION_SIDE_FILL");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("ignores older block trades with omitted or explicitly empty order IDs",async()=>{
 const parent={instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"parent-trade-0",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1999)};
 const omitted={instType:"SWAP",instId:proposal.instrumentId,billId:"8000",tradeId:"older-block-omitted",ts:String(now-3000)};
 const empty={instType:"SWAP",instId:proposal.instrumentId,billId:"7000",tradeId:"older-block-empty",ordId:"",clOrdId:"",ts:String(now-4000)};
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:[parent,omitted,empty],
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.fillHistoryLookups,1);
 assert.equal(calls.frozen.length,0);
});

test("rejects a pre-creation block trade with empty ordId and matching clOrdId",async()=>{
 const parent={instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"parent-trade-0",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1999)};
 const oldBlock={instType:"SWAP",instId:proposal.instrumentId,billId:"8000",tradeId:"older-block-match",
  ordId:"",clOrdId:proposal.clientOrderId,ts:String(now-3000)};
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:[parent,oldBlock]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_HISTORY_IDENTITY_MISMATCH");
 assert.equal(calls.frozen.length,1);
});

test("rejects a pre-creation fill that explicitly identifies the parent order",async()=>{
 const parent={instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"parent-trade-0",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1999)};
 const oldNamed={...parent,billId:"8000",tradeId:"older-named-fill",ts:String(now-3000)};
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:[parent,oldNamed]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_HISTORY_IDENTITY_MISMATCH");
 assert.equal(calls.frozen.length,1);
});

test("rejects duplicate trade IDs repeated across the order creation boundary",async()=>{
 const parent={instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"shared-trade",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1999)};
 const older={instType:"SWAP",instId:proposal.instrumentId,billId:"8000",tradeId:"shared-trade",
  ordId:"777777",ts:String(now-3000)};
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:[parent,older]});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_HISTORY_ORDER_INVALID");
 assert.equal(calls.frozen.length,1);
});

test("does not freeze on a future-dated opposite-side fill unrelated to the parent order",async()=>{
 const opposite={instType:"SWAP",instId:proposal.instrumentId,billId:"10000",tradeId:"future-short-fill",
  ordId:"777777",side:"sell",posSide:"short",fillSz:"0.1",fillPx:"50000",ts:String(now+1)};
 const parent={instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"parent-trade-0",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1999)};
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:[opposite,parent],
  state:riskState({openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.frozen.length,0);
});

test("verifies cumulative order fills against independently fetched private fills history",async()=>{
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],state:riskState({
  openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
  positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]
 })});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.fillHistoryLookups,1);
 assert.equal(calls.recorded[0].observation.fillHistoryVerified,true);
 assert.equal(calls.recorded[0].observation.fillHistoryPages,1);
});

test("freezes when a refreshed order timestamp advances but history does not explain the fill mismatch",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-1",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
  fillSz:"0.9",fillPx:"50000",ts:String(now-1500)}];
 const refreshedOrder={...filledOrder,uTime:String(now-500)};
 const {reconciler,calls}=setup({order:filledOrder,orderRows:[[filledOrder],[refreshedOrder]],algo:[liveAlgo],fillsHistory:fills});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_REFRESH_DOES_NOT_EXPLAIN_MISMATCH");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,0);
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("preserves an existing account freeze when a refresh does not explain the fill mismatch",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-1",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
  fillSz:"0.9",fillPx:"50000",ts:String(now-1500)}];
 const refreshedOrder={...filledOrder,uTime:String(now-500)};
 const {reconciler,calls}=setup({order:filledOrder,orderRows:[[filledOrder],[refreshedOrder]],algo:[liveAlgo],fillsHistory:fills,
  recordedState:"PARTIALLY_FILLED_UNPROTECTED",recordedFrozen:true});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.scopeFrozen,true);
 assert.equal(result.reason,"ORDER_FILL_REFRESH_DOES_NOT_EXPLAIN_MISMATCH");
 assert.equal(calls.deferred.length,0);
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.frozen.length,1);
});

test("accepts a same-millisecond refreshed order timestamp when cumulative fills and fill timestamp independently match",async()=>{
 const initial={...filledOrder,state:"partially_filled",accFillSz:"0.4",uTime:String(now-1500)};
 const refreshed={...initial,accFillSz:"0.5"};
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-tied",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
  fillSz:"0.5",fillPx:"50000",ts:String(now-1500)}];
 const {reconciler,calls}=setup({order:initial,orderRows:[[initial],[refreshed]],algo:[liveAlgo],fillsHistory:fills,
  state:riskState({accountSnapshotTimestamp:now-1000})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"FILL_HISTORY_PENDING");
 assert.equal(result.reason,"ORDER_FILL_HISTORY_REFRESHED");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,1);
 assert.equal(calls.frozen.length,0);
});

test("rejects a refreshed order timestamp that predates the latest matching fill",async()=>{
 const initial={...filledOrder,state:"partially_filled",accFillSz:"0.4",uTime:String(now-2000)};
 const refreshed={...initial,accFillSz:"0.5",uTime:String(now-1000)};
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-later",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
  fillSz:"0.5",fillPx:"50000",ts:String(now-500)}];
 const {reconciler,calls}=setup({order:initial,orderRows:[[initial],[refreshed]],algo:[liveAlgo],fillsHistory:fills,
  state:riskState({accountSnapshotTimestamp:now-400})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_REFRESH_PRECEDES_HISTORY");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,0);
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("defers only when refreshed cumulative fills exactly match the newer history total",async()=>{
 const initial={...filledOrder,state:"partially_filled",accFillSz:"0.4",uTime:String(now-1500)};
 const refreshed={...initial,accFillSz:"0.5",uTime:String(now-500)};
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-new",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"0.5",fillPx:"50000",ts:String(now-750)}];
 const {reconciler,calls}=setup({order:initial,orderRows:[[initial],[refreshed]],algo:[liveAlgo],fillsHistory:fills,
  state:riskState({accountSnapshotTimestamp:now-1000})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"FILL_HISTORY_PENDING");
 assert.equal(result.reason,"ORDER_FILL_HISTORY_REFRESHED");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,1);
 assert.equal(calls.frozen.length,0);
});

test("defers a multi-fill snapshot race only after the complete history total matches the refreshed order",async()=>{
 const initial={...filledOrder,state:"partially_filled",accFillSz:"0.4",uTime:String(now-1500)};
 const refreshed={...initial,accFillSz:"0.9",uTime:String(now-500)};
 const fills=[
  {instType:"SWAP",instId:proposal.instrumentId,billId:"9001",tradeId:"parent-new",
   ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"0.5",fillPx:"50000",ts:String(now-750)},
  {instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"parent-old",
   ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"0.4",fillPx:"50000",ts:String(now-1500)}
 ];
 const {reconciler,calls}=setup({order:initial,orderRows:[[initial],[refreshed]],algo:[liveAlgo],fillsHistory:fills,
  state:riskState({accountSnapshotTimestamp:now-1000})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"FILL_HISTORY_PENDING");
 assert.equal(result.reason,"ORDER_FILL_HISTORY_REFRESHED");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,1);
 assert.equal(calls.deferred[0].reason,"ORDER_FILL_HISTORY_REFRESHED");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,0);
});

test("freezes when same-side fill timestamp ties the position snapshot timestamp",async()=>{
 const parent={instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"parent-trade",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1500)};
 const tied={instType:"SWAP",instId:proposal.instrumentId,billId:"9001",tradeId:"unrelated-tied-snapshot",
  ordId:"777777",clOrdId:"unrelatedClient",side:"buy",posSide:"long",fillSz:"0.1",fillPx:"50000",ts:String(now-1000)};
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:[tied,parent],
  state:riskState({accountSnapshotTimestamp:now-1000})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_SNAPSHOT_PRECEDES_FILL_HISTORY");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes when same-side fill history is newer than the position snapshot",async()=>{
 const parent={instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"parent-trade",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1500)};
 const unrelated={instType:"SWAP",instId:proposal.instrumentId,billId:"9001",tradeId:"unrelated-after-snapshot",
  ordId:"777777",clOrdId:"unrelatedClient",side:"buy",posSide:"long",fillSz:"0.1",fillPx:"50000",ts:String(now-500)};
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:[unrelated,parent],
  state:riskState({accountSnapshotTimestamp:now-1000})});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_SNAPSHOT_PRECEDES_FILL_HISTORY");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes when a stale order still disagrees with independently fetched fills",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-1",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
  fillSz:"0.9",fillPx:"50000",ts:String(now-1500)}];
 const staleOrder={...filledOrder,cTime:String(now-30000),uTime:String(now-20000)};
 const {reconciler,calls}=setup({order:staleOrder,algo:[liveAlgo],fillsHistory:fills});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_REFRESH_PRECEDES_HISTORY");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,0);
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes a future-dated fill when the refreshed cumulative quantity does not advance",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-1",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
  fillSz:"1",fillPx:"50000",ts:String(now+1)}];
 const refreshedOrder={...filledOrder,uTime:String(now-500)};
 const {reconciler,calls}=setup({order:filledOrder,orderRows:[[filledOrder],[refreshedOrder]],algo:[liveAlgo],fillsHistory:fills});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_REFRESH_PRECEDES_HISTORY");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes a recent fill-history mismatch when the second parent-order read has not advanced",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-1",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
  fillSz:"0.9",fillPx:"50000",ts:String(now-1500)}];
 const {reconciler,calls}=setup({order:filledOrder,orderRows:[[filledOrder],[filledOrder]],algo:[liveAlgo],fillsHistory:fills});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_REFRESH_DOES_NOT_EXPLAIN_MISMATCH");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes when the refreshed parent order identity changes",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-1",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",
  fillSz:"0.9",fillPx:"50000",ts:String(now-1500)}];
 const changedOrder={...filledOrder,ordId:"999999",uTime:String(now-500)};
 const {reconciler,calls}=setup({order:filledOrder,orderRows:[[filledOrder],[changedOrder]],algo:[liveAlgo],fillsHistory:fills});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_REFRESH_IDENTITY_MISMATCH");
 assert.equal(calls.orderLookups,2);
 assert.equal(calls.deferred.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes when a matching exchange order fill carries a different client order identity",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"trade-1",
  ordId:"123456",clOrdId:"anotherOrder0001",side:"buy",posSide:"long",
  fillSz:"1",fillPx:"50000",ts:String(now-1500)}];
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:fills});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_HISTORY_IDENTITY_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("paginates complete private fills history and sums multiple fills with exact decimal arithmetic",async()=>{
 const first=[];
 for(let i=0;i<100;i++){
  const row={instType:"SWAP",instId:proposal.instrumentId,billId:String(1000-i),tradeId:"other-"+i,
   ordId:"700000",side:"sell",posSide:"short",fillSz:"0.1",fillPx:"50000",ts:String(now-1000-i)};
  if(i===10||i===11){row.ordId="123456";row.clOrdId=proposal.clientOrderId;row.side="buy";row.posSide="long";row.fillSz=i===10?"0.4":"0.6";}
  first.push(row);
 }
 const second=[{instType:"SWAP",instId:proposal.instrumentId,billId:"800",tradeId:"older-trade",
  ordId:"700001",side:"sell",posSide:"short",fillSz:"0.1",fillPx:"50000",ts:String(now-2500)}];
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsPages:[first,second],state:riskState({
  openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
  positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]
 })});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.fillHistoryLookups,2);
 assert.equal(calls.recorded[0].observation.fillHistoryPages,2);
});

test("fails closed when the fill-history pagination budget is exhausted before reaching order creation",async()=>{
 const pages=Array.from({length:10},(_,pageIndex)=>Array.from({length:100},(_,i)=>({
  instType:"SWAP",instId:proposal.instrumentId,billId:String(10000-pageIndex*100-i),tradeId:"recent-"+pageIndex+"-"+i,
  ordId:"700000",side:"sell",posSide:"short",fillSz:"0.1",fillPx:"50000",ts:String(now-1000-pageIndex*100-i)
 })));
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsPages:pages});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"ORDER_FILL_HISTORY_INCOMPLETE");
 assert.equal(calls.fillHistoryLookups,10);
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});


test("freezes when unrelated same-side close and reopen fills preserve the expected residual quantity",async()=>{
 const parent={instType:"SWAP",instId:proposal.instrumentId,billId:"9000",tradeId:"approved-parent-fill",
  ordId:"123456",clOrdId:proposal.clientOrderId,side:"buy",posSide:"long",fillSz:"1",fillPx:"50000",ts:String(now-1999)};
 const unrelatedReopen={instType:"SWAP",instId:proposal.instrumentId,billId:"10002",tradeId:"manual-reopen",
  ordId:"777778",clOrdId:"manualReopen",side:"buy",posSide:"long",fillSz:"0.6",fillPx:"50000",ts:String(now-700)};
 const unrelatedClose={instType:"SWAP",instId:proposal.instrumentId,billId:"10001",tradeId:"manual-close",
  ordId:"777777",clOrdId:"manualClose",side:"sell",posSide:"long",fillSz:"0.6",fillPx:"50000",ts:String(now-750)};
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],
  fillsHistory:[unrelatedReopen,unrelatedClose,parent],
  state:riskState({accountSnapshotTimestamp:now-1000,
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]})
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"POSITION_SNAPSHOT_PRECEDES_FILL_HISTORY");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("rechecks still-live OCO protection after fill history before recording reconciliation",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,
  algoReads:[[liveAlgo],[{...liveAlgo,state:"canceled",uTime:String(now)}]],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5,marginUsdt:2.5}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"1"}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"OCO_PROTECTION_CHANGED_DURING_RECONCILIATION");
 assert.equal(calls.algoLookups,2);
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

