import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveReviewerLedgerRpcClass } from "../src/okx-live-reviewer-durable-object.js";
const internalRpcCapability = "INTERNAL_RPC_CAPABILITY_FOR_TESTS_0123456789ABCDEF";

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


function rollbackContextFixture() {
  const statements = [];
  const legacySession = {
    subject: "reviewer-subject",
    created_at: 1000,
    absolute_expires_at: 7200000,
    idle_expires_at: 3600000,
    revoked_at: null,
    issuer_guard_version: null
  };
  return {
    statements,
    blockConcurrencyWhile(callback) { return Promise.resolve(callback()); },
    storage: {
      sql: {
        exec(statement, ...args) {
          statements.push(statement);
          if (statement.startsWith("PRAGMA table_info")) {
            return { toArray: () => [{name:"session_hash"},{name:"subject"},{name:"created_at"},{name:"absolute_expires_at"},{name:"idle_expires_at"},{name:"revoked_at"},{name:"issuer_guard_version"}] };
          }
          if (statement.includes("SELECT value FROM okx_live_reviewer_meta")) return { toArray: () => [{value:"1"}] };
          if (statement.includes("SELECT subject,created_at,absolute_expires_at,idle_expires_at,revoked_at,issuer_guard_version FROM okx_live_reviewer_sessions")) return { toArray: () => [legacySession] };
          return { toArray: () => [] };
        }
      },
      transactionSync(callback) { return callback(); }
    }
  };
}

test("Live reviewer Durable Object exposes OAuth/session and guarded execution RPC methods", () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  const ctx = contextFixture();
  const instance = new LiveLedger(ctx, {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
  assert.equal(ctx.statements.length, 9);
  assert.ok(ctx.statements.slice(0,4).every(statement => statement.startsWith("CREATE TABLE IF NOT EXISTS")));
  assert.match(ctx.statements[4], /^PRAGMA table_info\(okx_live_reviewer_sessions\)/);
  assert.match(ctx.statements[5], /^ALTER TABLE okx_live_reviewer_sessions ADD COLUMN issuer_guard_version/);
  assert.match(ctx.statements[6], /^SELECT value FROM okx_live_reviewer_meta/);
  assert.match(ctx.statements[7], /^DELETE FROM okx_live_reviewer_sessions/);
  assert.match(ctx.statements[8], /^INSERT INTO okx_live_reviewer_meta/);
  for (const method of [
    "admitOAuthStart", "createOAuthTransaction", "consumeOAuthTransaction",
    "createReviewerSession", "resolveReviewerSession", "touchReviewerSession",
    "revokeReviewerSession"
  ]) assert.equal(typeof instance[method], "function");
  for (const method of [
    "createExecutionIntent", "approveExecutionIntent", "rejectExecutionIntent",
    "claimExecutionSubmission", "recordExecutionSubmissionOutcome",
    "recordExecutionReconciliation", "freezeExecutionScope",
    "recoverAbandonedExecutionSubmissions", "activateExecutionOperatorKillSwitch",
    "claimExecutionCancellation", "recordExecutionCancellationOutcome",
    "recordExecutionCancellationVerification"
  ]) assert.equal(typeof instance[method], "function");
  for (const method of [
    "createIntent", "approveIntent", "claimSubmission", "recordSubmissionOutcome",
    "claimCancellation", "freezeScope", "getExecutionAccountIdentity",
    "bindExecutionAccountIdentity", "alarm", "fetch"
  ]) assert.equal(method in instance, false);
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
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "live-reviewer-subject",
    OKX_LIVE_INTERNAL_RPC_SECRET: internalRpcCapability
  });
  await assert.rejects(instance.createReviewerSession({
    sessionHash: "a".repeat(64),
    subject: "demo-reviewer-subject",
    createdAt: 1000,
    now: 1000,
    absoluteExpiresAt: 1000 + 3600000,
    idleExpiresAt: 1000 + 1800000
  }, internalRpcCapability), /INVALID_LIVE_REVIEWER_SESSION/);
});


test("Live reviewer session issuance requires the trusted Worker internal capability", async () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base);
  const instance = new LiveLedger(contextFixture(), {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject",
    OKX_LIVE_INTERNAL_RPC_SECRET: internalRpcCapability
  });
  const session = {sessionHash:"a".repeat(64),subject:"reviewer-subject",createdAt:1000,now:1000,absoluteExpiresAt:3601000,idleExpiresAt:1801000};
  await assert.rejects(instance.createReviewerSession(session), /LIVE_INTERNAL_RPC_UNAUTHORIZED/);
  const differentCapability = internalRpcCapability.slice(0, -1) + "X";
  await assert.rejects(instance.createReviewerSession(session, differentCapability), /LIVE_INTERNAL_RPC_UNAUTHORIZED/);
  assert.deepEqual(await instance.createReviewerSession(session, internalRpcCapability), {created:true});
});


test("Live reviewer rejects a legacy session after rollback when the issuer guard marker already exists", async () => {
  const LiveLedger = createOkxLiveReviewerLedgerRpcClass(Base, () => 2000);
  const ctx = rollbackContextFixture();
  const instance = new LiveLedger(ctx, {
    OKX_LIVE_REVIEWER_SCOPE_ID: "okx-live-reviewer-preview-v1",
    GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject"
  });
  const session = await instance.resolveReviewerSession({sessionHash:"a".repeat(64),now:2000});
  assert.equal(session, null);
  assert.equal(await instance.touchReviewerSession({sessionHash:"a".repeat(64)}), null,
    "rollback-issued legacy session must also be rejected during refresh");
  assert.equal(ctx.statements.some(statement => statement === "DELETE FROM okx_live_reviewer_sessions"), false,
    "existing issuer guard marker must not trigger a broad session purge");
});
