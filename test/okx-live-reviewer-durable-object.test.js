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
    "claimCancellation", "claimExecutionCancellation", "recordExecutionCancellationOutcome",
    "recordExecutionCancellationVerification", "freezeScope", "alarm", "fetch"
  ]) assert.equal(method in instance, false);
});

test("Live reconciliation deferral requires the internal monitor credential", async () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  const instance = new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
    OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: "s".repeat(48),
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
  await assert.rejects(
    instance.deferExecutionReconciliation({intentId:"intent-1",now:9999999999999,retryAfterMs:15000}),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
  await assert.rejects(
    instance.deferExecutionReconciliation({intentId:"intent-1",internalRpcSecret:"wrong".repeat(10),now:9999999999999,retryAfterMs:15000}),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
});

test("Live reviewer Durable Object rejects a Demo or malformed scope", () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  assert.throws(() => new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-demo-preview-v1",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  }), /INVALID_LIVE_REVIEWER_SCOPE/);
});

test("Live reviewer ledger does not accept a subject listed only for Demo", async () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  const instance = new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    GOOGLE_REVIEWER_SUBJECTS: "demo-reviewer-subject",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "live-reviewer-subject"
  });
  await assert.rejects(instance.createReviewerSession({
    sessionHash: "a".repeat(64),
    subject: "demo-reviewer-subject",
    createdAt: 1000,
    now: 1000,
    absoluteExpiresAt: 1000 + 3600000,
    idleExpiresAt: 1000 + 1800000
  }), /INVALID_LIVE_REVIEWER_SESSION/);
});
 
test("Live reconciliation coalesces concurrent requests per intent but permits different intents", async () => {
  const token = "s".repeat(48);
  const calls = [];
  const releases = new Map();
  const trustedFactory = () => ({
    mode: "live",
    readOnly: true,
    async reconcileIntent(intentId) {
      calls.push(intentId);
      await new Promise(resolve => releases.set(intentId, resolve));
      return { status: "RECONCILED", intentId };
    }
  });
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base, () => 1000, trustedFactory);
  const instance = new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: token
  });
  instance.executionLedgerReady = Promise.resolve({ freezeScope: async () => ({ frozen: true }) });
  const reconcile = intentId => instance.recordExecutionReconciliation({
    intentId,
    internalRpcSecret: token
  });

  const first = reconcile("intent-1");
  const duplicate = reconcile("intent-1");
  const independent = reconcile("intent-2");
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(calls.slice().sort(), ["intent-1", "intent-2"]);
  releases.get("intent-1")();
  releases.get("intent-2")();
  const [firstResult, duplicateResult, independentResult] = await Promise.all([first, duplicate, independent]);
  assert.deepEqual(firstResult, duplicateResult);
  assert.equal(firstResult.intentId, "intent-1");
  assert.equal(independentResult.intentId, "intent-2");
});


test("monitor RPC method adds no SQL after cold-start initialization has completed", async () => {
  const token = "s".repeat(48);
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base, () => 1000);
  const ctx = contextFixture();
  const instance = new LiveLedger(ctx, {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
    OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN: token
  });

  // A cold start initializes reviewer tables and, when configured, the
  // execution ledger. Await both promises before measuring the RPC method.
  await instance.ready;
  await instance.executionLedgerReady;
  const statementsAfterInitialization = ctx.statements.length;
  assert.ok(statementsAfterInitialization > 3);

  assert.deepEqual(instance.verifyExecutionMonitorRpc({ internalRpcSecret: token }), {
    status: "OK",
    mode: "live",
    scopeId: "okx-live-execution-preview-v1",
    readOnly: true,
    exchangeOrderWrites: false
  });
  assert.equal(ctx.statements.length, statementsAfterInitialization);
  assert.throws(
    () => instance.verifyExecutionMonitorRpc({ internalRpcSecret: "wrong" }),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
  assert.equal(ctx.statements.length, statementsAfterInitialization);
});
