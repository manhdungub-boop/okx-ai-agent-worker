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
function setup({order,algo=[],history=[],fillsHistory,fillsPages,state=riskState(),orderRows=[order],recordedState=null,recordedFrozen=false}={}){
 const calls={risk:0,recorded:[],frozen:[],deferred:[],historyLookups:0,fillHistoryLookups:0};
 const ledger={
  async getIntent(){return {intent_id:"intent-1",state:"UNKNOWN",proposal};},
  async recordReconciliation(input){calls.recorded.push(input);return {intentId:"intent-1",state:recordedState||input.observation.state,scopeFrozen:recordedFrozen};},
  async freezeScope(input){calls.frozen.push(input);return {frozen:true};},
  async deferReconciliation(input){calls.deferred.push(input);return {nextReconcileAt:input.now+input.retryAfterMs};}
 };
 const defaultFillHistory=(orderRows||[]).filter(row=>row&&Number(row.accFillSz)>0).map((row,index)=>({
  instType:"SWAP",instId:proposal.instrumentId,ordId:row.ordId,clOrdId:proposal.clientOrderId,
  billId:String(9000-index),tradeId:"trade-"+index,fillSz:row.accFillSz,fillPx:row.avgPx,
  side:row.side,posSide:row.posSide,fillTime:String(Number(row.cTime)+1)
 }));
 const accountClient={
  async getFillsHistory({instId,after,limit}){assert.equal(instId,proposal.instrumentId);assert.equal(limit,100);calls.fillHistoryLookups++;if(fillsPages){const page=fillsPages[calls.fillHistoryLookups-1]||[];if(calls.fillHistoryLookups>1)assert.equal(after,fillsPages[calls.fillHistoryLookups-2].at(-1)?.billId);return tagged(page);}return tagged(fillsHistory===undefined?defaultFillHistory:fillsHistory);},
  async getOrderByClientId(instId,clOrdId){assert.equal(instId,proposal.instrumentId);assert.equal(clOrdId,proposal.clientOrderId);return tagged(orderRows);},
  async getAlgoOrderByClientId(id){assert.equal(id,proposal.algoClientOrderId);return tagged(algo);},
  async getPositionsHistory(instId){assert.equal(instId,proposal.instrumentId);calls.historyLookups=(calls.historyLookups||0)+1;return tagged(history);}
 };
 const reconciler=createOkxDemoOrderReconciler({
  mode:"demo",accountClient,ledger,getRiskState:async()=>{calls.risk++;return state;},
  clock:()=>now,maxSnapshotAgeMs:5000
 });
 return {reconciler,calls};
}
const liveOrder={instId:proposal.instrumentId,clOrdId:proposal.clientOrderId,ordId:"123456",posSide:"long",
 side:"buy",tdMode:"isolated",ordType:"limit",sz:"1",px:"50000",accFillSz:"0",avgPx:"0",state:"live",
 cTime:String(now-2000),uTime:String(now-1000)};
const filledOrder={...liveOrder,accFillSz:"1",avgPx:"50000",state:"filled"};
const liveAlgo={instType:"SWAP",instId:proposal.instrumentId,ordType:"conditional",tdMode:"isolated",
 side:"sell",posSide:"long",algoClOrdId:proposal.algoClientOrderId,state:"live",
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

test("requires attached protection to match the position side, isolated mode and SWAP conditional type",async()=>{
 const invalidAlgos=[
  {...liveAlgo,side:"buy"},
  {...liveAlgo,posSide:"short"},
  {...liveAlgo,tdMode:"cross"},
  {...liveAlgo,ordType:"trigger"},
  {...liveAlgo,instType:"FUTURES"},
  {...liveAlgo,side:undefined},
  {...liveAlgo,posSide:undefined},
  {...liveAlgo,state:"effective"},
  {...liveAlgo,ordIdList:["triggered-child-order"]}
 ];
 for(const algo of invalidAlgos){
  const {reconciler,calls}=setup({order:filledOrder,algo:[algo],state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
  })});
  const result=await reconciler.reconcileIntent("intent-1");
  assert.equal(result.status,"RECONCILED");
  assert.equal(calls.recorded[0].observation.positionReconciled,true);
  assert.equal(calls.recorded[0].observation.protectionVerified,false);
  assert.equal(calls.frozen.length,0);
 }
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

test("unattributed full-close history cannot prove this intent's position is flat",async()=>{
 const order={...filledOrder,state:"canceled",accFillSz:"1",avgPx:"50000",
  cTime:String(now-2000),uTime:String(now-1000)};
 const history=[{instId:proposal.instrumentId,posSide:"long",mgnMode:"isolated",
  pos:"1",cTime:String(now-1500),uTime:String(now-500)}];
 const {reconciler,calls}=setup({order,history,state:riskState()});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"CANCELED");
 assert.equal(observation.positionNotionalUsdt,0);
 assert.equal(observation.positionReconciled,false);
 assert.equal(observation.reconciledFilledNotionalUsdt,0);
 assert.equal(observation.protectionVerified,false);
 assert.equal(calls.historyLookups,0);
 assert.equal(calls.frozen.length,0);
});

test("a ledger freeze after unresolved flat-position reconciliation is surfaced as attention required",async()=>{
 const {reconciler,calls}=setup({
  order:{...filledOrder,state:"canceled",accFillSz:"1",avgPx:"50000"},
  recordedState:"PROTECTION_FAILED",recordedFrozen:true
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(calls.recorded.length,1);
 assert.equal(calls.recorded[0].observation.positionReconciled,false);
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.state,"PROTECTION_FAILED");
 assert.equal(result.scopeFrozen,true);
});

test("a partially filled unprotected ledger state is surfaced as attention required",async()=>{
 const {reconciler,calls}=setup({
  order:{...liveOrder,accFillSz:"0.4",avgPx:"50000",state:"partially_filled"},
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

test("rejects invalid mode and incomplete dependencies",()=>{
 assert.throws(()=>createOkxDemoOrderReconciler({mode:"live"}),/DEMO_MODE_REQUIRED/);
});

test("verifies Demo cumulative fills against independently fetched order-scoped history",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[liveAlgo],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.fillHistoryLookups,1);
 assert.equal(calls.recorded[0].observation.fillHistoryVerified,true);
 assert.equal(calls.recorded[0].observation.fillHistoryPages,1);
});

test("freezes Demo reconciliation when private fill history quantity differs from accFillSz",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,ordId:"123456",clOrdId:proposal.clientOrderId,
  billId:"9001",tradeId:"trade-1",fillSz:"0.9",fillPx:"50000",side:"buy",posSide:"long",fillTime:String(now-1999)}];
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:fills});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"DEMO_FILL_TOTAL_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("freezes Demo reconciliation when fill history has a different client order ID",async()=>{
 const fills=[{instType:"SWAP",instId:proposal.instrumentId,ordId:"123456",clOrdId:"otherOrder0001",
  billId:"9001",tradeId:"trade-1",fillSz:"1",fillPx:"50000",side:"buy",posSide:"long",fillTime:String(now-1999)}];
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:fills});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"DEMO_FILL_HISTORY_IDENTITY_MISMATCH");
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("sums multiple Demo fills with exact decimal arithmetic",async()=>{
 const fills=[
  {instType:"SWAP",instId:proposal.instrumentId,ordId:"123456",clOrdId:proposal.clientOrderId,billId:"9002",tradeId:"trade-1",fillSz:"0.4",fillPx:"50000",side:"buy",posSide:"long",fillTime:String(now-1998)},
  {instType:"SWAP",instId:proposal.instrumentId,ordId:"123456",clOrdId:proposal.clientOrderId,billId:"9001",tradeId:"trade-2",fillSz:"0.6",fillPx:"50000",side:"buy",posSide:"long",fillTime:String(now-1999)}
 ];
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsHistory:fills,state:riskState({
  openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
  positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
 })});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.fillHistoryVerified,true);
});

test("paginates Demo fill history and sums split executions exactly",async()=>{
 const first=Array.from({length:100},(_,i)=>({
  instType:"SWAP",instId:proposal.instrumentId,ordId:"700000",clOrdId:"otherOrder0001",
  billId:String(1000-i),tradeId:"other-"+i,fillSz:"0.1",fillPx:"50000",side:"sell",posSide:"short",
  fillTime:String(now-1000-i)
 }));
 first[10]={...first[10],ordId:"123456",clOrdId:proposal.clientOrderId,tradeId:"target-1",fillSz:"0.4",side:"buy",posSide:"long"};
 first[11]={...first[11],ordId:"123456",clOrdId:proposal.clientOrderId,tradeId:"target-2",fillSz:"0.6",side:"buy",posSide:"long"};
 const second=[{instType:"SWAP",instId:proposal.instrumentId,ordId:"700001",clOrdId:"otherOrder0002",
  billId:"800",tradeId:"older-trade",fillSz:"0.1",fillPx:"50000",side:"sell",posSide:"short",fillTime:String(now-2500)}];
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsPages:[first,second],state:riskState({
  openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:5.2,marginUsdt:2.6}],
  positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:1}]
 })});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.fillHistoryLookups,2);
 assert.equal(calls.recorded[0].observation.fillHistoryPages,2);
});

test("freezes Demo reconciliation when fill history page budget is exhausted",async()=>{
 const pages=Array.from({length:10},(_,pageIndex)=>Array.from({length:100},(_,i)=>({
  instType:"SWAP",instId:proposal.instrumentId,ordId:"700000",clOrdId:"otherOrder0001",
  billId:String(10000-pageIndex*100-i),tradeId:"recent-"+pageIndex+"-"+i,fillSz:"0.1",fillPx:"50000",
  side:"sell",posSide:"short",fillTime:String(now-1000-pageIndex*100-i)
 })));
 const {reconciler,calls}=setup({order:filledOrder,algo:[liveAlgo],fillsPages:pages});
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"DEMO_FILL_HISTORY_INCOMPLETE");
 assert.equal(calls.fillHistoryLookups,10);
 assert.equal(calls.recorded.length,0);
 assert.equal(calls.frozen.length,1);
});

test("verifies attached TP/SL for a partially filled parent after its residual is canceled",async()=>{
 const partiallyFilledCanceled={...liveOrder,accFillSz:"0.4",avgPx:"50000",state:"canceled",uTime:String(now-500)};
 const {reconciler,calls}=setup({
  order:partiallyFilledCanceled,
  algo:[{...liveAlgo,sz:"0.4"}],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:2.1,marginUsdt:1.05}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"0.4"}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 const observation=calls.recorded[0].observation;
 assert.equal(observation.state,"CANCELED");
 assert.equal(observation.parentTerminal,true);
 assert.equal(observation.filledSize,"0.4");
 assert.equal(observation.remainingOrderNotionalUsdt,0);
 assert.equal(observation.positionReconciled,true);
 assert.equal(observation.fillHistoryVerified,true);
 assert.equal(observation.protectionVerified,true);
 assert.equal(calls.frozen.length,0);
});

test("passes a partial-fill TP/SL size mismatch to the ledger as unverified protection",async()=>{
 const partiallyFilledCanceled={...liveOrder,accFillSz:"0.4",avgPx:"50000",state:"canceled",uTime:String(now-500)};
 const {reconciler,calls}=setup({
  order:partiallyFilledCanceled,
  algo:[{...liveAlgo,sz:"0.3"}],
  state:riskState({
   openPositions:[{instrumentId:proposal.instrumentId,notionalUsdt:2.1,marginUsdt:1.05}],
   positionRisk:[{instrumentId:proposal.instrumentId,side:"long",contracts:"0.4"}]
  })
 });
 const result=await reconciler.reconcileIntent("intent-1");
 assert.equal(result.status,"RECONCILED");
 assert.equal(calls.recorded[0].observation.positionReconciled,true);
 assert.equal(calls.recorded[0].observation.protectionVerified,false);
 assert.equal(calls.frozen.length,0);
});


test("freezes a larger same-side position because aggregate exposure is not attributable to this intent",async()=>{
 const {reconciler,calls}=setup({
  order:filledOrder,algo:[{...liveAlgo,sz:"1.5"}],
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
