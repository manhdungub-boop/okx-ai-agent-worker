import { assertOkxLiveInternalRpcCapability } from "./okx-live-internal-rpc-capability.js";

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
export function createOkxLiveExecutionMonitorLedgerAdapter(stub, { internalRpcCapability } = {}) {
  if (!stub || REQUIRED.some(name => typeof stub[name] !== "function")) {
    fail("LIVE_EXECUTION_MONITOR_LEDGER_RPC_REQUIRED");
  }
  const capability = assertOkxLiveInternalRpcCapability(internalRpcCapability);
  return Object.freeze({
    listReconciliationCandidates: input => stub.listExecutionReconciliationCandidates(input, capability),
    getIntent: intentId => stub.getExecutionIntent(intentId, capability),
    getFreeze: () => stub.getExecutionFreeze(capability),
    deferReconciliation: input => stub.deferExecutionReconciliation(input, capability),
    freezeScope: input => stub.freezeExecutionScope(input, capability),
    recordReconciliation: input => stub.recordExecutionReconciliation(input, capability)
  });
}
