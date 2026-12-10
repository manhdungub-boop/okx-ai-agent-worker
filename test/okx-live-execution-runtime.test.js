import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionRuntime } from "../src/okx-live-execution-runtime.js";
import { EXAMPLE_LIVE_FUTURES_POLICY } from "../src/okx-live-futures-risk-engine.js";

const names=["createExecutionIntent","approveExecutionIntent","rejectExecutionIntent","claimExecutionSubmission","recordExecutionSubmissionOutcome","recordExecutionReconciliation","freezeExecutionScope","deferExecutionReconciliation","recoverAbandonedExecutionSubmissions","listExecutionReconciliationCandidates","getExecutionIntent","getExecutionEvents","getExecutionReconciliations","getExecutionFreeze","activateExecutionOperatorKillSwitch","getExecutionRiskMetrics","getExecutionInitialEquityBaseline","recordExecutionInitialEquityBaseline","appendExecutionEquitySnapshot","getExecutionLatestEquitySnapshotAt","getExecutionNextReconciliationAt","getExecutionImportCheckpoint","commitExecutionPnlImportPage","backfillExecutionImportBaselineHighWater","getExecutionImportBaselineBackfillAudit","getExecutionStrategyImportStreams","getExecutionIncrementalRefreshState","beginExecutionIncrementalRefresh","commitExecutionIncrementalPnlRefreshPage"];
function fixture({writeEnabled=false,freeze={frozen:false}}={}) {
 const stub={}; for(const name of names) stub[name]=async()=> name==="getExecutionFreeze"?freeze: name==="getExecutionStrategyImportStreams"?[]:null;
 const accountClient={getAccountPositionRisk:async()=>({}),getPositions:async()=>({}),getAccountConfig:async()=>({}),getLeverageInfo:async()=>({}),getPendingOrders:async()=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[]}),getOrderByClientId:async()=>({}),getAlgoOrderByClientId:async()=>({}),getFillsHistory:async()=>[],getFundingBillsHistory:async()=>[]};
 const publicClient={getInstrument:async()=>({}),getMarketSnapshot:async()=>({}),getPositionTiers:async()=>({})};
 return createOkxLiveExecutionRuntime({mode:"live",accountScopeId:"okx-live-execution-preview-v1",reviewerLedgerStub:stub,accountClient,publicClient,policy:EXAMPLE_LIVE_FUTURES_POLICY,getRiskWindow:async()=>({now:1800000000000,dayStart:1799913600000,weekStart:1799568000000,maxSnapshotAgeMs:5000}),writeEnabled,clock:()=>1800000000000});
}

test("Live runtime assembles all isolated read-only components and defaults to no order writes", async()=>{
 const runtime=fixture(); assert.equal(runtime.mode,"live"); assert.equal(runtime.writeEnabled,false);
 const status=await runtime.getStatus(); assert.equal(status.writeEnabled,false); assert.equal(status.orderRoutesEnabled,false); assert.equal(status.frozen,false);
 await assert.rejects(runtime.submitApproved({intentId:"i",fingerprint:"a".repeat(64)}),/LIVE_ORDER_WRITES_DISABLED/);
});

test("Live runtime fails closed without explicit policy, risk window, or signer for writes",()=>{
 const args={mode:"live",accountScopeId:"okx-live-execution-preview-v1",reviewerLedgerStub:{},accountClient:{},publicClient:{}};
 assert.throws(()=>createOkxLiveExecutionRuntime(args),/LIVE_OPERATOR_RISK_POLICY_AND_WINDOW_REQUIRED/);
 assert.throws(()=>createOkxLiveExecutionRuntime({...args,policy:EXAMPLE_LIVE_FUTURES_POLICY}),/LIVE_OPERATOR_RISK_POLICY_AND_WINDOW_REQUIRED/);
 assert.throws(()=>fixture({writeEnabled:true}),/LIVE_SIGNER_AND_AUTHORITY_REQUIRED/);
});

test("Live runtime refuses submission while the durable account freeze is active",async()=>{
 const runtime=fixture({freeze:{frozen:true}}); const status=await runtime.getStatus(); assert.equal(status.frozen,true);
 await assert.rejects(runtime.submitApproved({intentId:"i",fingerprint:"a".repeat(64)}),/LIVE_ORDER_WRITES_DISABLED/);
});
