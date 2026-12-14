const REQUIRED = [
  "listExecutionReconciliationCandidates",
  "getExecutionIntent",
  "getExecutionFreeze",
  "deferExecutionReconciliation",
  "freezeExecutionScope",
  "recordExecutionReconciliation"
];

function fail(code) { throw new Error(code); }

/**
 * Least-privilege Durable Object facade for the bounded Live monitor.
 * It deliberately excludes approval, submission, cancellation, equity/PnL
 * import, recovery, and execution-risk mutation capabilities.
 */
export function createOkxLiveExecutionMonitorLedgerAdapter(stub) {
  if (!stub || REQUIRED.some(name => typeof stub[name] !== "function")) {
    fail("LIVE_EXECUTION_MONITOR_LEDGER_RPC_REQUIRED");
  }
  return Object.freeze({
    listReconciliationCandidates: input => stub.listExecutionReconciliationCandidates(input),
    getIntent: intentId => stub.getExecutionIntent(intentId),
    getFreeze: () => stub.getExecutionFreeze(),
    deferReconciliation: input => stub.deferExecutionReconciliation(input),
    freezeScope: input => stub.freezeExecutionScope(input),
    recordReconciliation: input => stub.recordExecutionReconciliation(input)
  });
}
