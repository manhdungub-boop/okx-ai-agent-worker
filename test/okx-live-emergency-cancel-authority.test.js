import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveReviewerLedgerRpcClass } from "../src/okx-live-reviewer-durable-object.js";

class Base {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}

function contextFixture() {
  const statements = [];
  return {
    statements,
    blockConcurrencyWhile(callback) { return Promise.resolve(callback()); },
    storage: {
      sql: { exec(statement) { statements.push(statement); return { toArray: () => [] }; } },
      transactionSync(callback) { return callback(); }
    }
  };
}

test("Live reviewer Durable Object exposes no caller-snapshot cancellation RPCs with execution scope configured", async () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  const instance = new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
  await instance.executionLedgerReady;
  assert.ok(instance.executionLedger);
  for (const method of [
    "claimExecutionCancellation",
    "recordExecutionCancellationOutcome",
    "recordExecutionCancellationVerification",
    "claimCancellation",
    "recordCancellationOutcome",
    "recordCancellationVerification"
  ]) {
    assert.equal(method in instance, false, method + " must remain unavailable");
  }
});


test("Live reconciliation RPC rejects caller-asserted cancellation even with the private monitor credential", async () => {
  const token = "M".repeat(43);
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  const instance = new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
    OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: token,
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
  await instance.executionLedgerReady;
  await assert.rejects(
    instance.recordExecutionReconciliation({ intentId: "intent-1", observation: { state: "CANCELED" } }),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
  await assert.rejects(
    instance.recordExecutionReconciliation({ internalRpcSecret: "X".repeat(43), intentId: "intent-1", observation: { state: "CANCELED" } }),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
  for (const state of ["FILLED", "CANCELED", "REJECTED"]) {
    await assert.rejects(
      instance.recordExecutionReconciliation({ internalRpcSecret: token, intentId: "intent-1", observation: { state } }),
      /LIVE_TERMINAL_RECONCILIATION_UNVERIFIED/
    );
  }
});
