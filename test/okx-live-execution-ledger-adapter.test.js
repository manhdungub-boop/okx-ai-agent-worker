import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionLedgerAdapter } from "../src/okx-live-execution-ledger-adapter.js";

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
  const internalRpcSecret="A".repeat(43);
  const ledger=createOkxLiveExecutionLedgerAdapter(stub,{internalRpcSecret});
  assert.equal(await ledger.createIntent({intentId:"i1"}),"createExecutionIntent");
  assert.equal(await ledger.approveIntent({intentId:"i1"}),"approveExecutionIntent");
  assert.equal(await ledger.getImportCheckpoint("okx_live_fills:BTC-USDT-SWAP"),"getExecutionImportCheckpoint");
  assert.equal(await ledger.commitRealizedPnlImportPage({streamKey:"okx_live_fills:BTC-USDT-SWAP"}),"commitExecutionPnlImportPage");
  assert.equal(await ledger.getRiskMetrics({now:1}),"getExecutionRiskMetrics");
  assert.equal(await ledger.recordReconciliation({intentId:"i1",observation:{state:"CANCELED"}}),"recordExecutionReconciliation");
  assert.deepEqual(calls.find(call=>call.name==="recordExecutionReconciliation").args[0],{intentId:"i1",internalRpcSecret});
  assert.equal(await ledger.freezeScope({intentId:"i1",reason:"RECONCILIATION_FAILED",now:1}),"freezeExecutionScope");
  assert.deepEqual(calls.find(call=>call.name==="freezeExecutionScope").args[0],{intentId:"i1",reason:"RECONCILIATION_FAILED",internalRpcSecret});
  assert.equal(await ledger.deferReconciliation({intentId:"i1",reason:"FILL_HISTORY_PENDING",retryAfterMs:30000,now:1}),"deferExecutionReconciliation");
  assert.deepEqual(calls.find(call=>call.name==="deferExecutionReconciliation").args[0],{intentId:"i1",reason:"FILL_HISTORY_PENDING",retryAfterMs:30000,internalRpcSecret});
  assert.equal(await ledger.getFreeze(),"getExecutionFreeze");
  assert.equal(await ledger.activateOperatorKillSwitch({reason:"OPERATOR_EMERGENCY_STOP",sessionSecret:"opaque"}),"activateExecutionOperatorKillSwitch");
  assert.equal(await ledger.claimCancellation({intentId:"i1",sessionSecret:"opaque"}),"claimExecutionCancellation");
  assert.equal(await ledger.recordCancellationOutcome({intentId:"i1",operationId:"op1",sessionSecret:"opaque"}),"recordExecutionCancellationOutcome");
  assert.equal(await ledger.recordCancellationVerification({intentId:"i1",operationId:"op1",sessionSecret:"opaque"}),"recordExecutionCancellationVerification");
  assert.equal(calls.length,13);
  assert.equal("submitOrder" in ledger,false);
  assert.equal("cancelOrder" in ledger,false);
  assert.equal("execute" in ledger,false);
  assert.equal(Object.isFrozen(ledger),true);
});

test("Live ledger adapter fails closed if any required RPC method is absent", () => {
  assert.throws(()=>createOkxLiveExecutionLedgerAdapter({}),/LIVE_EXECUTION_LEDGER_RPC_REQUIRED/);
  const stub={}; for(const name of methods) stub[name]=()=>{}; delete stub.commitExecutionPnlImportPage;
  assert.throws(()=>createOkxLiveExecutionLedgerAdapter(stub),/LIVE_EXECUTION_LEDGER_RPC_REQUIRED/);
});


test("Live read-only adapter remains compatible without emergency cancellation RPCs and fails closed if invoked", () => {
  const stub={}; for(const name of methods) stub[name]=()=>name;
  delete stub.claimExecutionCancellation;
  delete stub.recordExecutionCancellationOutcome;
  delete stub.recordExecutionCancellationVerification;
  const ledger=createOkxLiveExecutionLedgerAdapter(stub);
  assert.equal(typeof ledger.getRiskMetrics,"function");
  assert.throws(()=>ledger.claimCancellation({}),/LIVE_EXECUTION_CANCELLATION_RPC_REQUIRED/);
  assert.throws(()=>ledger.recordCancellationOutcome({}),/LIVE_EXECUTION_CANCELLATION_RPC_REQUIRED/);
  assert.throws(()=>ledger.recordCancellationVerification({}),/LIVE_EXECUTION_CANCELLATION_RPC_REQUIRED/);
});


test("Live ledger adapter refuses reconciliation writes without the internal monitor credential", () => {
  const stub={}; for(const name of methods) stub[name]=()=>name;
  const ledger=createOkxLiveExecutionLedgerAdapter(stub);
  assert.throws(()=>ledger.recordReconciliation({intentId:"i1"}),/LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/);
  assert.throws(()=>ledger.freezeScope({intentId:"i1",reason:"RECONCILIATION_FAILED"}),/LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/);
  assert.throws(()=>ledger.deferReconciliation({intentId:"i1",reason:"FILL_HISTORY_PENDING"}),/LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/);
});
