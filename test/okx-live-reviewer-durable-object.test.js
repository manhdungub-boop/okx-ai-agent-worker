import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveReviewerLedgerRpcClass } from "../src/okx-live-reviewer-durable-object.js";

class Base {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}

test("Live reviewer Durable Object exposes only OAuth and session RPC methods", () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  const instance = new LiveLedger({}, {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    GOOGLE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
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
  assert.throws(() => new LiveLedger({}, {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-demo-preview-v1",
    GOOGLE_REVIEWER_SUBJECTS: "reviewer-subject"
  }), /INVALID_LIVE_REVIEWER_SCOPE/);
});
