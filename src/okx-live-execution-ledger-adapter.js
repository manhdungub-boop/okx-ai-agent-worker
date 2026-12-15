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
export function createOkxLiveExecutionLedgerAdapter(stub, { internalRpcSecret } = {}) {
  if (!stub || REQUIRED.some(name => typeof stub[name] !== "function")) {
    fail("LIVE_EXECUTION_LEDGER_RPC_REQUIRED");
  }
  return Object.freeze({
    createIntent: input => stub.createExecutionIntent(input),
    approveIntent: input => stub.approveExecutionIntent(input),
    rejectIntent: input => stub.rejectExecutionIntent(input),
    claimSubmission: input => stub.claimExecutionSubmission(input),
    recordSubmissionOutcome: input => stub.recordExecutionSubmissionOutcome(input),
    recordReconciliation: input => {
      if (typeof internalRpcSecret !== "string" || internalRpcSecret.length < 40) {
        fail("LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED");
      }
      if (typeof input?.intentId !== "string" || !input.intentId.trim()) fail("INVALID_INTENT_ID");
      // Caller observations are deliberately discarded. The Durable Object
      // performs a fresh OKX GET-only reconciliation before any ledger write.
      return stub.recordExecutionReconciliation({ intentId: input.intentId, internalRpcSecret });
    },
    claimCancellation: input => callCancellationRpc(stub, "claimExecutionCancellation", input),
    recordCancellationOutcome: input => callCancellationRpc(stub, "recordExecutionCancellationOutcome", input),
    recordCancellationVerification: input => callCancellationRpc(stub, "recordExecutionCancellationVerification", input),
    freezeScope: input => {
      if (typeof internalRpcSecret !== "string" || internalRpcSecret.length < 40) {
        fail("LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED");
      }
      if (typeof input?.intentId !== "string" || !input.intentId.trim()) fail("INVALID_INTENT_ID");
      const { now, ...safeInput } = input;
      return stub.freezeExecutionScope({ ...safeInput, internalRpcSecret });
    },
    deferReconciliation: input => {
      if (typeof internalRpcSecret !== "string" || internalRpcSecret.length < 40) {
        fail("LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED");
      }
      if (typeof input?.intentId !== "string" || !input.intentId.trim()) fail("INVALID_INTENT_ID");
      const { now, ...safeInput } = input;
      return stub.deferExecutionReconciliation({ ...safeInput, internalRpcSecret });
    },
    recoverAbandonedSubmissions: input => stub.recoverAbandonedExecutionSubmissions(input),
    listReconciliationCandidates: input => stub.listExecutionReconciliationCandidates(input),
    getIntent: intentId => stub.getExecutionIntent(intentId),
    getEvents: intentId => stub.getExecutionEvents(intentId),
    getReconciliations: intentId => stub.getExecutionReconciliations(intentId),
    getFreeze: () => stub.getExecutionFreeze(),
    activateOperatorKillSwitch: input => stub.activateExecutionOperatorKillSwitch(input),
    getRiskMetrics: input => stub.getExecutionRiskMetrics(input),
    getInitialEquityBaseline: () => stub.getExecutionInitialEquityBaseline(),
    recordInitialEquityBaseline: input => stub.recordExecutionInitialEquityBaseline(input),
    appendEquitySnapshot: input => stub.appendExecutionEquitySnapshot(input),
    getLatestEquitySnapshotAt: () => stub.getExecutionLatestEquitySnapshotAt(),
    getNextReconciliationAt: () => stub.getExecutionNextReconciliationAt(),
    getImportCheckpoint: streamKey => stub.getExecutionImportCheckpoint(streamKey),
    commitRealizedPnlImportPage: input => stub.commitExecutionPnlImportPage(input),
    backfillImportBaselineHighWater: (streamKey, committedAt) => stub.backfillExecutionImportBaselineHighWater(streamKey, committedAt),
    getImportBaselineBackfillAudit: streamKey => stub.getExecutionImportBaselineBackfillAudit(streamKey),
    getStrategyImportStreams: () => stub.getExecutionStrategyImportStreams(),
    getIncrementalRefreshState: streamKey => stub.getExecutionIncrementalRefreshState(streamKey),
    beginIncrementalRefresh: (streamKey, startedAt) => stub.beginExecutionIncrementalRefresh(streamKey, startedAt),
    commitIncrementalPnlRefreshPage: input => stub.commitExecutionIncrementalPnlRefreshPage(input)
  });
}
