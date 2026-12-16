import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionRuntime } from "../src/okx-live-execution-runtime.js";
import { EXAMPLE_LIVE_FUTURES_POLICY } from "../src/okx-live-futures-risk-engine.js";

const names=["createExecutionIntent","approveExecutionIntent","rejectExecutionIntent","claimExecutionSubmission","recordExecutionSubmissionOutcome","recordExecutionReconciliation","freezeExecutionScope","deferExecutionReconciliation","recoverAbandonedExecutionSubmissions","listExecutionReconciliationCandidates","getExecutionIntent","getExecutionEvents","getExecutionReconciliations","getExecutionFreeze","activateExecutionOperatorKillSwitch","getExecutionRiskMetrics","getExecutionInitialEquityBaseline","recordExecutionInitialEquityBaseline","appendExecutionEquitySnapshot","getExecutionLatestEquitySnapshotAt","getExecutionNextReconciliationAt","getExecutionImportCheckpoint","commitExecutionPnlImportPage","backfillExecutionImportBaselineHighWater","getExecutionImportBaselineBackfillAudit","getExecutionStrategyImportStreams","getExecutionIncrementalRefreshState","beginExecutionIncrementalRefresh","commitExecutionIncrementalPnlRefreshPage"];
function fixture({writeEnabled=false,freeze={frozen:false},getRiskWindow,timezone="Asia/Ho_Chi_Minh"}={}) {
 const stub={}; for(const name of names) stub[name]=async(...args)=> name==="getExecutionFreeze"?freeze: name==="getExecutionStrategyImportStreams"?[]: name==="recordExecutionReconciliation"?{status:"RPC_RECONCILED",intentId:args[0]?.intentId??"intent-1",observation:{source:"durable-object"}}:null;
 const accountClient={getAccountPositionRisk:async()=>({}),getPositions:async()=>({}),getAccountConfig:async()=>({}),getLeverageInfo:async()=>({}),getPendingOrders:async()=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[]}),getOrderByClientId:async()=>({}),getOrderById:async()=>({}),getAlgoOrderByClientId:async()=>({}),getFillsHistory:async()=>[],getFundingBillsHistory:async()=>[]};
 const publicClient={getInstrument:async()=>({}),getMarketSnapshot:async()=>({}),getPositionTiers:async()=>({})};
 return createOkxLiveExecutionRuntime({mode:"live",accountScopeId:"okx-live-execution-preview-v1",reviewerLedgerStub:stub,internalRpcSecret:"A".repeat(43),accountClient,publicClient,policy:EXAMPLE_LIVE_FUTURES_POLICY,getRiskWindow,timezone,writeEnabled,clock:()=>1800000000000});
}

test("Live runtime assembles isolated read-only components and defaults to no order writes", async()=>{
 const runtime=fixture(); assert.equal(runtime.mode,"live"); assert.equal(runtime.writeEnabled,false);
 const status=await runtime.getStatus(); assert.equal(status.writeEnabled,false); assert.equal(status.orderRoutesEnabled,false); assert.equal(status.frozen,false);
 await assert.rejects(runtime.submitApproved({intentId:"i",fingerprint:"a".repeat(64)}),/LIVE_ORDER_WRITES_DISABLED/);
});

test("Live runtime delegates both reconciliation entry points to the authenticated Durable Object RPC", async()=>{
 const runtime=fixture();
 assert.equal(runtime.reconciler.mode,"live");
 assert.equal(runtime.reconciler.readOnly,true);
 const result=await runtime.reconcile("intent-1");
 assert.equal(result.status,"RPC_RECONCILED");
 assert.equal(result.intentId,"intent-1");
 assert.deepEqual(result.observation,{source:"durable-object"});
 const nestedResult=await runtime.reconciler.reconcileIntent("intent-2");
 assert.equal(nestedResult.status,"RPC_RECONCILED");
 assert.equal(nestedResult.intentId,"intent-2");
 assert.deepEqual(nestedResult.observation,{source:"durable-object"});
});

test("Live runtime supplies a trusted Vietnam timezone risk window by default", async()=>{
 const runtime=fixture();
 const window=await runtime.getRiskWindow();
 assert.equal(window.timezone,"Asia/Ho_Chi_Minh");
 assert.equal(window.now,1800000000000);
 assert.ok(window.dayStart<=window.now);
 assert.ok(window.weekStart<=window.dayStart);
 assert.equal(window.maxSnapshotAgeMs,5000);
});

test("Live runtime preserves an explicitly injected risk window for deterministic callers", async()=>{
 const expected={now:1800000000000,dayStart:1799913600000,weekStart:1799568000000,maxSnapshotAgeMs:5000};
 const runtime=fixture({getRiskWindow:async()=>expected});
 assert.deepEqual(await runtime.getRiskWindow(),expected);
});

test("Live runtime fails closed without an operator policy or valid ledger",()=>{
 const args={mode:"live",accountScopeId:"okx-live-execution-preview-v1",reviewerLedgerStub:{},accountClient:{},publicClient:{}};
 assert.throws(()=>createOkxLiveExecutionRuntime(args),/LIVE_OPERATOR_RISK_POLICY_REQUIRED/);
 assert.throws(()=>createOkxLiveExecutionRuntime({...args,policy:EXAMPLE_LIVE_FUTURES_POLICY}),/LIVE_EXECUTION_LEDGER_RPC_REQUIRED/);
 assert.throws(()=>fixture({writeEnabled:true}),/LIVE_SIGNER_AND_AUTHORITY_REQUIRED/);
});

test("Live runtime refuses submission while the durable account freeze is active",async()=>{
 const runtime=fixture({freeze:{frozen:true}}); const status=await runtime.getStatus(); assert.equal(status.frozen,true);
 await assert.rejects(runtime.submitApproved({intentId:"i",fingerprint:"a".repeat(64)}),/LIVE_ORDER_WRITES_DISABLED/);
});
