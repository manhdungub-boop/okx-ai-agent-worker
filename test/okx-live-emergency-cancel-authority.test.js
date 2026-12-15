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
