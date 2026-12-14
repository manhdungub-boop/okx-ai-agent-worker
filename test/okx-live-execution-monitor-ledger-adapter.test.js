import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionMonitorLedgerAdapter } from "../src/okx-live-execution-monitor-ledger-adapter.js";

const INTERNAL_RPC_CAPABILITY = "INTERNAL_RPC_CAPABILITY_FOR_TESTS_0123456789ABCDEF";

const rpcNames = [
  "listExecutionReconciliationCandidates",
  "getExecutionIntent",
  "getExecutionFreeze",
  "deferExecutionReconciliation",
  "freezeExecutionScope",
  "recordExecutionReconciliation"
];

test("monitor ledger adapter exposes only its six bounded reconciliation RPCs", async () => {
  const calls = [];
  const stub = Object.fromEntries(rpcNames.map(name => [name, async (...args) => { calls.push([name, ...args]); return name; }]));
  const ledger = createOkxLiveExecutionMonitorLedgerAdapter(stub, { internalRpcCapability: INTERNAL_RPC_CAPABILITY });
  assert.deepEqual(Object.keys(ledger).sort(), [
    "deferReconciliation", "freezeScope", "getFreeze", "getIntent", "listReconciliationCandidates", "recordReconciliation"
  ].sort());
  assert.equal(Object.isFrozen(ledger), true);
  assert.equal(await ledger.listReconciliationCandidates({ limit: 5 }), "listExecutionReconciliationCandidates");
  assert.equal(await ledger.getIntent("intent-1"), "getExecutionIntent");
  assert.equal(await ledger.getFreeze(), "getExecutionFreeze");
  assert.equal(await ledger.deferReconciliation({ intentId: "intent-1" }), "deferExecutionReconciliation");
  assert.equal(await ledger.freezeScope({ intentId: "intent-1" }), "freezeExecutionScope");
  assert.equal(await ledger.recordReconciliation({ intentId: "intent-1" }), "recordExecutionReconciliation");
  assert.equal(calls.length, 6);
  for (const forbidden of ["createIntent", "approveIntent", "rejectIntent", "claimSubmission", "recordSubmissionOutcome", "claimCancellation", "recordCancellationOutcome", "activateOperatorKillSwitch", "recordInitialEquityBaseline", "appendEquitySnapshot", "commitRealizedPnlImportPage"]) {
    assert.equal(forbidden in ledger, false, `monitor adapter must not expose ${forbidden}`);
  }
});

test("monitor ledger adapter fails closed when any required RPC is missing", () => {
  const stub = Object.fromEntries(rpcNames.map(name => [name, async () => null]));
  delete stub.recordExecutionReconciliation;
  assert.throws(() => createOkxLiveExecutionMonitorLedgerAdapter(stub), /LIVE_EXECUTION_MONITOR_LEDGER_RPC_REQUIRED/);
  assert.throws(() => createOkxLiveExecutionMonitorLedgerAdapter(null), /LIVE_EXECUTION_MONITOR_LEDGER_RPC_REQUIRED/);
  assert.throws(() => createOkxLiveExecutionMonitorLedgerAdapter(Object.fromEntries(rpcNames.map(name => [name, async () => null]))), /LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED/);
});
