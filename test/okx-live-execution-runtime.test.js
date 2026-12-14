import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionRuntime } from "../src/okx-live-execution-runtime.js";
import { loadOkxLiveExecutionApprovalPolicy } from "../src/okx-live-execution-approval-policy.js";
import { EXAMPLE_LIVE_FUTURES_POLICY } from "../src/okx-live-futures-risk-engine.js";

const names=["createExecutionIntent","approveExecutionIntent","rejectExecutionIntent","claimExecutionSubmission","recordExecutionSubmissionOutcome","recordExecutionReconciliation","freezeExecutionScope","deferExecutionReconciliation","recoverAbandonedExecutionSubmissions","listExecutionReconciliationCandidates","getExecutionIntent","getExecutionEvents","getExecutionReconciliations","getExecutionFreeze","activateExecutionOperatorKillSwitch","getExecutionRiskMetrics","getExecutionInitialEquityBaseline","recordExecutionInitialEquityBaseline","appendExecutionEquitySnapshot","getExecutionLatestEquitySnapshotAt","getExecutionNextReconciliationAt","getExecutionImportCheckpoint","commitExecutionPnlImportPage","backfillExecutionImportBaselineHighWater","getExecutionImportBaselineBackfillAudit","getExecutionStrategyImportStreams","getExecutionIncrementalRefreshState","beginExecutionIncrementalRefresh","commitExecutionIncrementalPnlRefreshPage"];
function fixture({writeEnabled=false,freeze={frozen:false},getRiskWindow,timezone="Asia/Ho_Chi_Minh",accountScopeId="okx-live-execution-preview-v1",policy=EXAMPLE_LIVE_FUTURES_POLICY,env,liveApprovalDocument,approverSubjects=[],signer,signerAuthority,clock=()=>1800000000000,maxLeverage,maxMarketDataAgeMs,maxAccountSnapshotAgeMs,maxSnapshotAgeMs,approvalTtlMs}={}) {
 const stub={}; for(const name of names) stub[name]=async()=> name==="getExecutionFreeze"?freeze: name==="getExecutionStrategyImportStreams"?[]:null;
 const accountClient={getAccountPositionRisk:async()=>({}),getPositions:async()=>({}),getAccountConfig:async()=>({}),getLeverageInfo:async()=>({}),getPendingOrders:async()=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[]}),getOrderByClientId:async()=>({}),getOrderById:async()=>({}),getAlgoOrderByClientId:async()=>({}),getFillsHistory:async()=>[],getFundingBillsHistory:async()=>[]};
 const publicClient={getInstrument:async()=>({}),getMarketSnapshot:async()=>({}),getPositionTiers:async()=>({})};
 return createOkxLiveExecutionRuntime({mode:"live",accountScopeId,reviewerLedgerStub:stub,accountClient,publicClient,policy,getRiskWindow,timezone,writeEnabled,env,liveApprovalDocument,approverSubjects,signer,signerAuthority,clock,maxLeverage,maxMarketDataAgeMs,maxAccountSnapshotAgeMs,maxSnapshotAgeMs,approvalTtlMs});
}

test("Live runtime assembles isolated read-only components and defaults to no order writes", async()=>{
 const runtime=fixture(); assert.equal(runtime.mode,"live"); assert.equal(runtime.writeEnabled,false);
 const status=await runtime.getStatus(); assert.equal(status.writeEnabled,false); assert.equal(status.orderRoutesEnabled,false); assert.equal(status.frozen,false);
 await assert.rejects(runtime.submitApproved({intentId:"i",fingerprint:"a".repeat(64)}),/LIVE_ORDER_WRITES_DISABLED/);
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
 assert.throws(()=>fixture({writeEnabled:true}),/LIVE_ORDER_WRITE_FLAGS_DISABLED/);
});

test("Live runtime requires both independent write flags before any Live signer is considered",()=>{
 const args={mode:"live",accountScopeId:"okx-live-execution-preview-v1",reviewerLedgerStub:{},accountClient:{},publicClient:{},policy:EXAMPLE_LIVE_FUTURES_POLICY,writeEnabled:true};
 assert.throws(()=>createOkxLiveExecutionRuntime({...args,env:{OKX_LIVE_EXECUTION_ENABLED:"true"}}),/LIVE_ORDER_WRITE_FLAGS_DISABLED/);
 assert.throws(()=>createOkxLiveExecutionRuntime({...args,env:{OKX_LIVE_ORDER_WRITES_ENABLED:"true"}}),/LIVE_ORDER_WRITE_FLAGS_DISABLED/);
 assert.throws(()=>createOkxLiveExecutionRuntime({...args,env:{OKX_LIVE_EXECUTION_ENABLED:"true",OKX_LIVE_ORDER_WRITES_ENABLED:"true"}}),/LIVE_EXECUTION_SCOPE_MISMATCH/);
});


test("Live runtime binds write enablement to a fresh allowlisted approval and exact risk policy",()=>{
 const approvedPolicy={
  capitalUsdt:100,maxLossPerTradeUsdt:0.25,dailyLossLimitUsdt:1,weeklyLossLimitUsdt:2.5,
  maxDrawdownUsdt:2.5,maxConcurrentPositions:1,maxPositionNotionalUsdt:25,maxAggregateExposureUsdt:25,
  allowedInstruments:["BTC-USDT-SWAP","ETH-USDT-SWAP"],allowedMarginModes:["isolated"],
  maxLeverage:2,minRewardRisk:1.5,maxMarketDataAgeMs:30000,minLiquidationBufferPct:0.02,
  roundTripFeeReserveRate:0.001,fundingReserveRate:0.001,allowedSides:["long","short"],allowedOrderTypes:["limit"]
 };
 const approval={
  status:"APPROVED_FOR_LIVE_EXECUTION",enabled:true,approved:true,notForExecution:false,
  scope:"okx-live-execution-live-v1",accountingCurrency:"USDT",
  calendar:{timezone:"Asia/Ho_Chi_Minh"},
  approval:{approvedBy:"reviewer-subject",approvalId:"approval-identifier-20261213",approvedAt:new Date(1800000000000-60000).toISOString()},
  policy:approvedPolicy
 };
 const args={
  mode:"live",accountScopeId:"okx-live-execution-live-v1",reviewerLedgerStub:{},
  accountClient:{},publicClient:{},policy:approvedPolicy,writeEnabled:true,
  env:{OKX_LIVE_EXECUTION_ENABLED:"true",OKX_LIVE_ORDER_WRITES_ENABLED:"true"},
  liveApprovalDocument:approval,approverSubjects:["reviewer-subject"],clock:()=>1800000000000
 };
 // Approval and risk-policy gates pass, but the independent signer gate remains mandatory.
 assert.throws(()=>createOkxLiveExecutionRuntime(args),/LIVE_SIGNER_AND_AUTHORITY_REQUIRED/);
 assert.throws(()=>createOkxLiveExecutionRuntime({...args,policy:{...approvedPolicy,maxLeverage:3}}),/LIVE_APPROVED_POLICY_MISMATCH/);
 assert.throws(()=>createOkxLiveExecutionRuntime({...args,liveApprovalDocument:{...approval,approval:{...approval.approval,approvedAt:new Date(1800000000000-25*60*60*1000).toISOString()}}}),/LIVE_APPROVAL_EXPIRED_OR_INVALID/);
});


test("Live approval loader returns a deeply immutable copy of the approved risk policy",()=>{
 const policy={
  capitalUsdt:100,maxLossPerTradeUsdt:0.25,dailyLossLimitUsdt:1,weeklyLossLimitUsdt:2.5,
  maxDrawdownUsdt:2.5,maxConcurrentPositions:1,maxPositionNotionalUsdt:25,maxAggregateExposureUsdt:25,
  allowedInstruments:["BTC-USDT-SWAP","ETH-USDT-SWAP"],allowedMarginModes:["isolated"],
  maxLeverage:2,minRewardRisk:1.5,maxMarketDataAgeMs:30000,minLiquidationBufferPct:0.02,
  roundTripFeeReserveRate:0.001,fundingReserveRate:0.001,allowedSides:["long","short"],allowedOrderTypes:["limit"]
 };
 const document={status:"APPROVED_FOR_LIVE_EXECUTION",enabled:true,approved:true,notForExecution:false,
  scope:"okx-live-execution-live-v1",accountingCurrency:"USDT",calendar:{timezone:"Asia/Ho_Chi_Minh"},
  approval:{approvedBy:"reviewer-subject",approvalId:"approval-identifier-20261213",approvedAt:new Date(1800000000000-60000).toISOString()},policy};
 const result=loadOkxLiveExecutionApprovalPolicy(document,{approverSubjects:["reviewer-subject"],now:1800000000000});
 assert.equal(result.valid,true);
 assert.notEqual(result.policy,policy);
 assert.equal(Object.isFrozen(result.policy),true);
 assert.equal(Object.isFrozen(result.policy.allowedInstruments),true);
 assert.throws(()=>{result.policy.maxLeverage=3;},TypeError);
 assert.throws(()=>{result.policy.allowedInstruments.push("SOL-USDT-SWAP");},TypeError);
});

test("Write-enabled Live runtime rejects untrusted calendar and looser runtime limits",async()=>{
 const policy={capitalUsdt:100,maxLossPerTradeUsdt:0.25,dailyLossLimitUsdt:1,weeklyLossLimitUsdt:2.5,maxDrawdownUsdt:2.5,maxConcurrentPositions:1,maxPositionNotionalUsdt:25,maxAggregateExposureUsdt:25,allowedInstruments:["BTC-USDT-SWAP","ETH-USDT-SWAP"],allowedMarginModes:["isolated"],maxLeverage:2,minRewardRisk:1.5,maxMarketDataAgeMs:30000,minLiquidationBufferPct:0.02,roundTripFeeReserveRate:0.001,fundingReserveRate:0.001,allowedSides:["long","short"],allowedOrderTypes:["limit"]};
 const approval={status:"APPROVED_FOR_LIVE_EXECUTION",enabled:true,approved:true,notForExecution:false,scope:"okx-live-execution-live-v1",accountingCurrency:"USDT",calendar:{timezone:"Asia/Ho_Chi_Minh"},approval:{approvedBy:"reviewer-subject",approvalId:"approval-identifier-20261213",approvedAt:new Date(1800000000000-60000).toISOString()},policy};
 const base={writeEnabled:true,accountScopeId:"okx-live-execution-live-v1",policy,env:{OKX_LIVE_EXECUTION_ENABLED:"true",OKX_LIVE_ORDER_WRITES_ENABLED:"true"},liveApprovalDocument:approval,approverSubjects:["reviewer-subject"],signer:{mode:"live",writeEnabled:true,signOrder:async()=>{throw new Error("TEST_MUST_NOT_SIGN");}},signerAuthority:Object.freeze({})};
 assert.throws(()=>fixture({...base,timezone:"UTC"}),/LIVE_APPROVED_RISK_WINDOW_REQUIRED/);
 assert.throws(()=>fixture({...base,getRiskWindow:async()=>({dayStart:0,weekStart:0,now:1800000000000})}),/LIVE_APPROVED_RISK_WINDOW_REQUIRED/);
 assert.throws(()=>fixture({...base,maxLeverage:3}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 assert.throws(()=>fixture({...base,maxLeverage:0.5}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 assert.throws(()=>fixture({...base,maxLeverage:1.5}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 assert.throws(()=>fixture({...base,maxMarketDataAgeMs:30001}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 assert.throws(()=>fixture({...base,maxAccountSnapshotAgeMs:5001}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 assert.throws(()=>fixture({...base,maxAccountSnapshotAgeMs:0}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 assert.throws(()=>fixture({...base,maxSnapshotAgeMs:5001}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 assert.throws(()=>fixture({...base,maxSnapshotAgeMs:0}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 assert.throws(()=>fixture({...base,approvalTtlMs:60001}),/LIVE_RUNTIME_RISK_LIMIT_OVERRIDE/);
 const valid=fixture(base);
 const validWindow=await valid.getRiskWindow();
 assert.equal(validWindow.timezone,"Asia/Ho_Chi_Minh");
 assert.equal(validWindow.now,1800000000000);
 assert.equal(valid.approvedPolicy.maxLeverage,2);
 const tightened=fixture({...base,maxLeverage:1,maxMarketDataAgeMs:5000});
 assert.equal(tightened.approvedPolicy.maxLeverage,1);
 assert.equal(tightened.approvedPolicy.maxMarketDataAgeMs,5000);
 assert.equal(tightened.approvedPolicy.dailyLossLimitUsdt,1);
 assert.equal(Object.isFrozen(tightened.approvedPolicy),true);
});

test("Live runtime refuses submission while the durable account freeze is active",async()=>{
 const runtime=fixture({freeze:{frozen:true}}); const status=await runtime.getStatus(); assert.equal(status.frozen,true);
 await assert.rejects(runtime.submitApproved({intentId:"i",fingerprint:"a".repeat(64)}),/LIVE_ORDER_WRITES_DISABLED/);
});
