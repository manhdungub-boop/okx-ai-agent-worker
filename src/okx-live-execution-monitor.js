function fail(code) { throw new Error(code); }

/**
 * Bounded, read-only Live reconciliation batch.
 * A caller must complete the accounting precheck before any due intent is
 * reconciled. No order-write path is exposed by this monitor.
 */
export async function runOkxLiveExecutionMonitor({
  mode, runtime, clock = () => Date.now(), batchSize = 5,
  submissionTimeoutMs = 15000, beforeReconciliation
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (!runtime || runtime.mode !== "live" || runtime.writeEnabled !== false ||
      !runtime.ledger || typeof runtime.ledger.listReconciliationCandidates !== "function" ||
      typeof runtime.ledger.recordReconciliation !== "function" ||
      typeof clock !== "function" ||
      beforeReconciliation !== undefined && typeof beforeReconciliation !== "function" ||
      !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10 ||
      !Number.isSafeInteger(submissionTimeoutMs) || submissionTimeoutMs < 1000 || submissionTimeoutMs > 60000) {
    fail("INVALID_LIVE_EXECUTION_MONITOR");
  }

  const now = clock();
  if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_MONITOR_CLOCK");
  const candidates = await runtime.ledger.listReconciliationCandidates({
    now, limit: batchSize, submissionTimeoutMs
  });
  if (!Array.isArray(candidates) || candidates.length > batchSize) {
    fail("INVALID_DURABLE_RECONCILIATION_BATCH");
  }

  const hasValidCandidate = candidates.some(candidate =>
    candidate && typeof candidate.intentId === "string" && candidate.intentId.trim()
  );
  if (hasValidCandidate) {
    if (typeof beforeReconciliation !== "function") fail("LIVE_RECONCILIATION_PRECHECK_REQUIRED");
    const ready = await beforeReconciliation();
    if (ready !== true) {
      return Object.freeze({
        status: "ATTENTION_REQUIRED", mode: "live", readOnly: true,
        exchangeOrderWrites: false, checked: 0, results: Object.freeze([])
      });
    }
  }

  const results = [];
  let firstFailure = null;
  let freezeFailure = false;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate.intentId !== "string" || !candidate.intentId.trim()) {
      results.push({ status: "ATTENTION_REQUIRED", reason: "INVALID_RECONCILIATION_CANDIDATE" });
      continue;
    }
    try {
      results.push(await runtime.ledger.recordReconciliation({ intentId: candidate.intentId }));
    } catch (error) {
      if (firstFailure === null) firstFailure = error;
      try {
        // A failed or unauthenticated reconciliation must latch the execution scope.
        // Freeze is intentionally one-way and uses the Durable Object's own clock.
        const freezeResult = await runtime.ledger.freezeScope({
          intentId: candidate.intentId, reason: "RECONCILIATION_FAILED"
        });
        if (freezeResult?.frozen !== true) freezeFailure = true;
      } catch {
        freezeFailure = true;
      }
      results.push({
        status: "ATTENTION_REQUIRED", intentId: candidate.intentId,
        reason: "RECONCILIATION_EXCEPTION"
      });
    }
  }
  if (freezeFailure) fail("LIVE_EXECUTION_SCOPE_FREEZE_FAILED");
  if (firstFailure !== null) throw firstFailure;
  const attention = results.some(result => result?.status !== "RECONCILED");
  return Object.freeze({
    status: attention ? "ATTENTION_REQUIRED" : results.length ? "RECONCILED" : "NOT_DUE",
    mode: "live", readOnly: true, exchangeOrderWrites: false,
    checked: results.length, results: Object.freeze(results)
  });
}
