import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createOkxLiveReviewerLedgerRpcClass, createOkxLiveTrustedReconciler } from "../src/okx-live-reviewer-durable-object.js";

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


test("Live reconciliation RPC rejects caller observations and independently runs the trusted verifier", async () => {
  const token = "M".repeat(43);
  const now = 1800000000000;
  const calls = [];
  const trustedReconcilerFactory = ({ env, ledger, clock }) => {
    assert.equal(env.OKX_LIVE_READONLY_API_KEY, "fixture-key-a");
    assert.equal(typeof ledger.getRiskMetrics, "function");
    assert.equal(clock(), now);
    return {
      mode: "live", readOnly: true,
      async reconcileIntent(intentId) {
        calls.push(intentId);
        return { status: "RECONCILED", intentId, verifiedBy: "durable-object" };
      }
    };
  };
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base, () => now, trustedReconcilerFactory);
  const instance = new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
    OKX_LIVE_INTERNAL_RPC_SECRET: token,
    OKX_LIVE_READONLY_API_KEY: "fixture-key-a",
    OKX_LIVE_READONLY_SECRET_KEY: "fixture-key-b",
    OKX_LIVE_READONLY_PASSPHRASE: "fixture-key-c",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
  await instance.executionLedgerReady;
  await assert.rejects(
    instance.recordExecutionReconciliation({ intentId: "intent-1", observation: { state: "CANCELED" } }),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
  await assert.rejects(
    instance.recordExecutionReconciliation({ internalRpcSecret: "X".repeat(43), intentId: "intent-1" }),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
  for (const state of ["FILLED", "CANCELED", "REJECTED", "PARTIALLY_FILLED", "OPEN"]) {
    await assert.rejects(
      instance.recordExecutionReconciliation({ internalRpcSecret: token, intentId: "intent-1", observation: { state } }),
      /LIVE_CALLER_RECONCILIATION_OBSERVATION_NOT_ACCEPTED/
    );
  }
  assert.deepEqual(calls, []);
  const result = await instance.recordExecutionReconciliation({ internalRpcSecret: token, intentId: "intent-verified" });
  assert.deepEqual(result, { status: "RECONCILED", intentId: "intent-verified", verifiedBy: "durable-object" });
  assert.deepEqual(calls, ["intent-verified"]);
});

test("trusted Live reconciler never falls back to general Live credentials", () => {
  assert.throws(() => createOkxLiveTrustedReconciler({
    env: {
      OKX_LIVE_API_KEY: "fixture-key-a",
      OKX_LIVE_SECRET_KEY: "fixture-key-b",
      OKX_LIVE_PASSPHRASE: "fixture-key-c"
    },
    ledger: { getRiskMetrics() { return {}; } },
    clock: () => 1800000000000
  }), /LIVE_READ_ONLY_CREDENTIALS_MISSING/);
});

test("trusted Live reconciler composes the approved Preview policy with a GET-only client", () => {
  const policyJson = readFileSync(new URL("../docs/okx-live-risk-policy-proposal.json", import.meta.url), "utf8");
  const now = 1800000000000;
  const ledger = {
    async getIntent() { return null; },
    async recordReconciliation() { return {}; },
    async freezeScope() { return {}; },
    async deferReconciliation() { return {}; },
    async getRiskMetrics() { return { dailyRealizedLossUsdt: 0, weeklyRealizedLossUsdt: 0, strategyDrawdownUsdt: 0 }; }
  };
  const reconciler = createOkxLiveTrustedReconciler({
    env: {
      OKX_LIVE_READONLY_API_KEY: "fixture-key-a",
      OKX_LIVE_READONLY_SECRET_KEY: "fixture-key-b",
      OKX_LIVE_READONLY_PASSPHRASE: "fixture-key-c",
      OKX_LIVE_RISK_POLICY_JSON: policyJson
    },
    ledger, clock: () => now,
    fetchImpl: async () => { throw new Error("network access is not expected during construction"); }
  });
  assert.equal(reconciler.mode, "live");
  assert.equal(reconciler.readOnly, true);
  assert.equal(typeof reconciler.reconcileIntent, "function");
  assert.equal("submitOrder" in reconciler, false);
  assert.equal("cancelOrder" in reconciler, false);
});

test("monitor freeze and deferral RPCs authenticate and use Durable Object time", async () => {
  const token = "M".repeat(43);
  const now = 1800000000000;
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base, () => now, () => ({
    mode: "live", readOnly: true, async reconcileIntent() { return {}; }
  }));
  const instance = new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    OKX_LIVE_EXECUTION_SCOPE_ID: "okx-live-execution-preview-v1",
    OKX_LIVE_INTERNAL_RPC_SECRET: token,
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
  const ledger = await instance.executionLedgerReady;
  ledger.freezeScope = async input => input;
  ledger.deferReconciliation = async input => input;
  await assert.rejects(
    instance.freezeExecutionScope({ intentId: "intent-1", reason: "RECONCILIATION_FAILED" }),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
  await assert.rejects(
    instance.deferExecutionReconciliation({ intentId: "intent-1", reason: "FILL_HISTORY_PENDING" }),
    /LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED/
  );
  const future = now + 86400000;
  const frozen = await instance.freezeExecutionScope({
    internalRpcSecret: token, intentId: "intent-1", reason: "RECONCILIATION_FAILED", now: future
  });
  assert.deepEqual(frozen, { intentId: "intent-1", reason: "RECONCILIATION_FAILED", now });
  const deferred = await instance.deferExecutionReconciliation({
    internalRpcSecret: token, intentId: "intent-1", reason: "FILL_HISTORY_PENDING", retryAfterMs: 30000, now: future
  });
  assert.deepEqual(deferred, { intentId: "intent-1", reason: "FILL_HISTORY_PENDING", retryAfterMs: 30000, now });
});
