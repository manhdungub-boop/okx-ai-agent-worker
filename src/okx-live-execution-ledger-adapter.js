import { assertOkxLiveInternalRpcCapability } from "./okx-live-internal-rpc-capability.js";

const REQUIRED = [
  "createExecutionIntent", "approveExecutionIntent", "rejectExecutionIntent",
  "claimExecutionSubmission", "recordExecutionSubmissionOutcome", "recordExecutionReconciliation",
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
function fail(code) { throw new Error(code); }
function callCancellationRpc(stub, name, input) {
  if (typeof stub[name] !== "function") fail("LIVE_EXECUTION_CANCELLATION_RPC_REQUIRED");
  return stub[name](input);
}

/**
 * Maps the Live reviewer Durable Object RPC into the stable ledger interface
 * consumed by the Live importer, equity snapshot, risk metrics and reconciler.
 * The adapter intentionally exposes no raw SQL and no exchange write client.
 */
export function createOkxLiveExecutionLedgerAdapter(stub, { internalRpcCapability } = {}) {
  if (!stub || REQUIRED.some(name => typeof stub[name] !== "function")) {
    fail("LIVE_EXECUTION_LEDGER_RPC_REQUIRED");
  }
  const capability = assertOkxLiveInternalRpcCapability(internalRpcCapability);
  return Object.freeze({
    createIntent: input => stub.createExecutionIntent(input),
    approveIntent: input => stub.approveExecutionIntent(input),
    rejectIntent: input => stub.rejectExecutionIntent(input),
    claimSubmission: input => stub.claimExecutionSubmission(input, capability),
    recordSubmissionOutcome: input => stub.recordExecutionSubmissionOutcome(input, capability),
    recordReconciliation: input => stub.recordExecutionReconciliation(input, capability),
    claimCancellation: input => callCancellationRpc(stub, "claimExecutionCancellation", input),
    recordCancellationOutcome: input => callCancellationRpc(stub, "recordExecutionCancellationOutcome", input),
    recordCancellationVerification: input => callCancellationRpc(stub, "recordExecutionCancellationVerification", input),
    freezeScope: input => stub.freezeExecutionScope(input, capability),
    deferReconciliation: input => stub.deferExecutionReconciliation(input, capability),
    recoverAbandonedSubmissions: input => stub.recoverAbandonedExecutionSubmissions(input, capability),
    listReconciliationCandidates: input => stub.listExecutionReconciliationCandidates(input, capability),
    getIntent: intentId => stub.getExecutionIntent(intentId, capability),
    getEvents: intentId => stub.getExecutionEvents(intentId, capability),
    getReconciliations: intentId => stub.getExecutionReconciliations(intentId, capability),
    getFreeze: () => stub.getExecutionFreeze(capability),
    activateOperatorKillSwitch: input => stub.activateExecutionOperatorKillSwitch(input),
    getRiskMetrics: input => stub.getExecutionRiskMetrics(input, capability),
    getAccountIdentity: () => { if (typeof stub.getExecutionAccountIdentity !== "function") fail("LIVE_ACCOUNT_IDENTITY_RPC_REQUIRED"); return stub.getExecutionAccountIdentity(capability); },
    bindAccountIdentity: input => { if (typeof stub.bindExecutionAccountIdentity !== "function") fail("LIVE_ACCOUNT_IDENTITY_RPC_REQUIRED"); return stub.bindExecutionAccountIdentity(input, capability); },
    getInitialEquityBaseline: () => stub.getExecutionInitialEquityBaseline(capability),
    recordInitialEquityBaseline: input => stub.recordExecutionInitialEquityBaseline(input, capability),
    appendEquitySnapshot: input => stub.appendExecutionEquitySnapshot(input, capability),
    getLatestEquitySnapshotAt: () => stub.getExecutionLatestEquitySnapshotAt(capability),
    getNextReconciliationAt: () => stub.getExecutionNextReconciliationAt(capability),
    getImportCheckpoint: streamKey => stub.getExecutionImportCheckpoint(streamKey, capability),
    commitRealizedPnlImportPage: input => stub.commitExecutionPnlImportPage(input, capability),
    backfillImportBaselineHighWater: (streamKey, committedAt) => stub.backfillExecutionImportBaselineHighWater(streamKey, committedAt, capability),
    getImportBaselineBackfillAudit: streamKey => stub.getExecutionImportBaselineBackfillAudit(streamKey, capability),
    getStrategyImportStreams: () => stub.getExecutionStrategyImportStreams(capability),
    getIncrementalRefreshState: streamKey => stub.getExecutionIncrementalRefreshState(streamKey, capability),
    beginIncrementalRefresh: (streamKey, startedAt) => stub.beginExecutionIncrementalRefresh(streamKey, startedAt, capability),
    commitIncrementalPnlRefreshPage: input => stub.commitExecutionIncrementalPnlRefreshPage(input, capability)
  });
}
