import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionLedgerAdapter } from "../src/okx-live-execution-ledger-adapter.js";

const INTERNAL_RPC_CAPABILITY = "INTERNAL_RPC_CAPABILITY_FOR_TESTS_0123456789ABCDEF";

const methods = [
  "createExecutionIntent", "approveExecutionIntent", "rejectExecutionIntent",
  "claimExecutionSubmission", "recordExecutionSubmissionOutcome", "recordExecutionReconciliation",
  "claimExecutionCancellation", "recordExecutionCancellationOutcome", "recordExecutionCancellationVerification",
  "freezeExecutionScope", "deferExecutionReconciliation", "recoverAbandonedExecutionSubmissions",
  "listExecutionReconciliationCandidates", "getExecutionIntent", "getExecutionEvents",
  "getExecutionReconciliations", "getExecutionFreeze", "activateExecutionOperatorKillSwitch", "getExecutionRiskMetrics",
  "getExecutionInitialEquityBaseline", "recordExecutionInitialEquityBaseline",
  "appendExecutionEquitySnapshot", "getExecutionLatestEquitySnapshotAt",
  "getExecutionNextReconciliationAt", "getExecutionImportCheckpoint",
  "commitExecutionPnlImportPage", "backfillExecutionImportBaselineHighWater",
  "getExecutionImportBaselineBackfillAudit", "getExecutionStrategyImportStreams",
  "getExecutionIncrementalRefreshState", "beginExecutionIncrementalRefresh",
  "commitExecutionIncrementalPnlRefreshPage"
];

test("Live ledger adapter maps all reviewer RPC methods without exposing Demo or exchange-write APIs", async () => {
  const calls=[]; const stub={};
  for (const name of methods) stub[name]=async(...args)=>{calls.push({name,args});return name;};
  const ledger=createOkxLiveExecutionLedgerAdapter(stub, { internalRpcCapability: INTERNAL_RPC_CAPABILITY });
  assert.equal(await ledger.createIntent({intentId:"i1"}),"createExecutionIntent");
  assert.equal(await ledger.approveIntent({intentId:"i1"}),"approveExecutionIntent");
  assert.equal(await ledger.getImportCheckpoint("okx_live_fills:BTC-USDT-SWAP"),"getExecutionImportCheckpoint");
  assert.equal(await ledger.commitRealizedPnlImportPage({streamKey:"okx_live_fills:BTC-USDT-SWAP"}),"commitExecutionPnlImportPage");
  assert.equal(await ledger.getRiskMetrics({now:1}),"getExecutionRiskMetrics");
  assert.equal(await ledger.getFreeze(),"getExecutionFreeze");
  assert.equal(await ledger.activateOperatorKillSwitch({reason:"OPERATOR_EMERGENCY_STOP",sessionSecret:"opaque"}),"activateExecutionOperatorKillSwitch");
  assert.equal(await ledger.claimCancellation({intentId:"i1",sessionSecret:"opaque"}),"claimExecutionCancellation");
  assert.equal(await ledger.recordCancellationOutcome({intentId:"i1",operationId:"op1",sessionSecret:"opaque"}),"recordExecutionCancellationOutcome");
  assert.equal(await ledger.recordCancellationVerification({intentId:"i1",operationId:"op1",sessionSecret:"opaque"}),"recordExecutionCancellationVerification");
  assert.equal(calls.length,10);
  assert.equal("submitOrder" in ledger,false);
  assert.equal("cancelOrder" in ledger,false);
  assert.equal("execute" in ledger,false);
  assert.equal(Object.isFrozen(ledger),true);
});

test("Live ledger adapter fails closed if any required RPC method is absent", () => {
  assert.throws(()=>createOkxLiveExecutionLedgerAdapter({}),/LIVE_EXECUTION_LEDGER_RPC_REQUIRED/);
  const stub={}; for(const name of methods) stub[name]=()=>{}; delete stub.commitExecutionPnlImportPage;
  assert.throws(()=>createOkxLiveExecutionLedgerAdapter(stub),/LIVE_EXECUTION_LEDGER_RPC_REQUIRED/);
  const complete={}; for(const name of methods) complete[name]=()=>{};
  assert.throws(()=>createOkxLiveExecutionLedgerAdapter(complete),/LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED/);
});


test("Live read-only adapter remains compatible without emergency cancellation RPCs and fails closed if invoked", () => {
  const stub={}; for(const name of methods) stub[name]=()=>name;
  delete stub.claimExecutionCancellation;
  delete stub.recordExecutionCancellationOutcome;
  delete stub.recordExecutionCancellationVerification;
  const ledger=createOkxLiveExecutionLedgerAdapter(stub, { internalRpcCapability: INTERNAL_RPC_CAPABILITY });
  assert.equal(typeof ledger.getRiskMetrics,"function");
  assert.throws(()=>ledger.claimCancellation({}),/LIVE_EXECUTION_CANCELLATION_RPC_REQUIRED/);
  assert.throws(()=>ledger.recordCancellationOutcome({}),/LIVE_EXECUTION_CANCELLATION_RPC_REQUIRED/);
  assert.throws(()=>ledger.recordCancellationVerification({}),/LIVE_EXECUTION_CANCELLATION_RPC_REQUIRED/);
});
