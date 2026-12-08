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

test("Live reviewer Durable Object exposes only OAuth and session RPC methods", () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  const ctx = contextFixture();
  const instance = new LiveLedger(ctx, {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
  assert.equal(ctx.statements.length, 3);
  assert.ok(ctx.statements.every(statement => statement.startsWith("CREATE TABLE IF NOT EXISTS")));
  for (const method of [
    "admitOAuthStart", "createOAuthTransaction", "consumeOAuthTransaction",
    "createReviewerSession", "resolveReviewerSession", "touchReviewerSession",
    "revokeReviewerSession"
  ]) assert.equal(typeof instance[method], "function");
  for (const method of [
    "createIntent", "approveIntent", "claimSubmission", "recordSubmissionOutcome",
    "claimCancellation", "freezeScope", "alarm", "fetch"
  ]) assert.equal(method in instance, false);
});

test("Live reviewer Durable Object rejects a Demo or malformed scope", () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  assert.throws(() => new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-demo-preview-v1",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  }), /INVALID_LIVE_REVIEWER_SCOPE/);
});
