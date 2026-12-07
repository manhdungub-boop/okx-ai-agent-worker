import { OkxDemoExecutionLedger as CoreLedger } from "./okx-demo-execution-ledger.js";
import { createGoogleReviewerAuthenticator } from "./google-reviewer-authenticator.js";
import { runOkxDemoExecutionMonitorCron } from "./okx-demo-execution-monitor-cron.js";
import { getOkxDemoExecutionLedgerStub, okxDemoExecutionObjectName } from "./okx-demo-execution-ledger-binding.js";
export { getOkxDemoExecutionLedgerStub, okxDemoExecutionObjectName } from "./okx-demo-execution-ledger-binding.js";

function fail(code) { throw new Error(code); }
const validScope = value => typeof value === "string" && value.trim().length > 0 && value.length <= 128;

/**
 * Internal RPC adapter only. Do not add a public fetch route or expose these
 * methods through a general-purpose proxy. The Worker coordinator must still
 * authenticate every request; this object independently verifies the Google OIDC ID token.
 */
export function createOkxDemoExecutionLedgerRpcClass(DurableObjectBase, LedgerClass = CoreLedger, GoogleAuthenticatorFactory = createGoogleReviewerAuthenticator) {
  if (typeof DurableObjectBase !== "function" || typeof LedgerClass !== "function" || typeof GoogleAuthenticatorFactory !== "function") {
    fail("INVALID_EXECUTION_DURABLE_OBJECT_CONFIGURATION");
  }
  return class OkxDemoExecutionLedgerRpc extends DurableObjectBase {
    #approvalAuthority;
    #authenticateGoogle;

    constructor(ctx, env) {
      super(ctx, env);
      const scopeId = env?.OKX_DEMO_EXECUTION_SCOPE_ID;
      if (!validScope(scopeId)) fail("INVALID_EXECUTION_SCOPE");
      this.ctx = ctx;
      this.env = env;
      this.#approvalAuthority = Object.freeze({ capability: "trusted-reviewer-boundary" });
      const allowedSubjects = typeof env?.GOOGLE_REVIEWER_SUBJECTS === "string"
        ? env.GOOGLE_REVIEWER_SUBJECTS.split(",").map(value=>value.trim())
        : [];
      this.#authenticateGoogle = typeof env?.GOOGLE_OAUTH_CLIENT_ID === "string" && allowedSubjects.length
        ? GoogleAuthenticatorFactory({
            clientId:env.GOOGLE_OAUTH_CLIENT_ID,
            allowedSubjects,fetchImpl:globalThis.fetch,cryptoProvider:globalThis.crypto
          })
        : null;
      this.ledger = new LedgerClass(ctx, { scopeId, cryptoProvider: globalThis.crypto, approvalAuthority: this.#approvalAuthority });
    }
    async #scheduleAlarm() {
      if (typeof this.ledger.getNextReconciliationAt !== "function" ||
          typeof this.ctx?.storage?.setAlarm !== "function") return;
      const next = this.ledger.getNextReconciliationAt();
      if (Number.isSafeInteger(next)) {
        await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
      } else if (typeof this.ctx.storage.deleteAlarm === "function") {
        await this.ctx.storage.deleteAlarm();
      }
    }
    async alarm() {
      try {
        await runOkxDemoExecutionMonitorCron(this.env, () => Date.now(), this.ledger);
      } catch {
        try {
          const now = Date.now();
          const due = this.ledger.listReconciliationCandidates({ now, limit: 10 });
          for (const candidate of due) {
            await this.ledger.freezeScope({ intentId:candidate.intentId, reason:"MONITOR_FAILED", now });
            await this.ledger.deferReconciliation({ intentId:candidate.intentId, reason:"MONITOR_FAILED", now, retryAfterMs:30000 });
          }
        } catch {
          // Fail closed: storage/credential failures are surfaced by the owning Worker.
        }
      }
      await this.#scheduleAlarm();
    }
    async createIntent(input) { return this.ledger.createIntent(input); }
    async #verifiedReviewer(idToken) {
      if (!this.#authenticateGoogle || typeof idToken !== "string" || !idToken.trim()) {
        fail("GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED");
      }
      const request = new Request("https://internal.invalid/okx-demo-approval", {
        headers: { Authorization: "Bearer " + idToken }
      });
      const principal = await this.#authenticateGoogle(request);
      if (!principal || typeof principal.subject !== "string" || !principal.subject.trim() ||
          !Array.isArray(principal.roles) || !principal.roles.includes("reviewer")) {
        fail("GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED");
      }
      return principal.subject;
    }
    // The Durable Object independently verifies the pinned Google OIDC ID token.
    // Caller-supplied reviewer fields are ignored; the private capability is injected only after verification.
    async approveIntent(input) {
      const reviewer = await this.#verifiedReviewer(input?.idToken);
      const { idToken, ...safeInput } = input;
      return this.ledger.approveIntent({ ...safeInput, reviewer, authority:this.#approvalAuthority });
    }
    async rejectIntent(input) {
      const reviewer = await this.#verifiedReviewer(input?.idToken);
      const { idToken, ...safeInput } = input;
      return this.ledger.rejectIntent({ ...safeInput, reviewer, authority:this.#approvalAuthority });
    }
    async claimSubmission(input) { const result=await this.ledger.claimSubmission(input); await this.#scheduleAlarm(); return result; }
    async claimCancellation(input) { return this.ledger.claimCancellation(input); }
    async recordCancellationOutcome(input) { const result=await this.ledger.recordCancellationOutcome(input); await this.#scheduleAlarm(); return result; }
    async recordCancellationVerification(input) { const result=await this.ledger.recordCancellationVerification(input); await this.#scheduleAlarm(); return result; }
    async recordSubmissionOutcome(input) { const result=await this.ledger.recordSubmissionOutcome(input); await this.#scheduleAlarm(); return result; }
    async recordReconciliation(input) { const result=await this.ledger.recordReconciliation(input); await this.#scheduleAlarm(); return result; }
    async freezeScope(input) { const result=await this.ledger.freezeScope(input); await this.#scheduleAlarm(); return result; }
    async deferReconciliation(input) { const result=await this.ledger.deferReconciliation(input); await this.#scheduleAlarm(); return result; }
    async recoverAbandonedSubmissions(input) { const result=await this.ledger.recoverAbandonedSubmissions(input); await this.#scheduleAlarm(); return result; }
    async listReconciliationCandidates(input) { const result=await this.ledger.listReconciliationCandidates(input); await this.#scheduleAlarm(); return result; }
    async getIntent(intentId) { return this.ledger.getIntent(intentId); }
    async getEvents(intentId) { return this.ledger.getEvents(intentId); }
    async getReconciliations(intentId) { return this.ledger.getReconciliations(intentId); }
    async commitRealizedPnlImportPage(input) { return this.ledger.commitRealizedPnlImportPage(input); }
    async appendEquitySnapshot(input) { return this.ledger.appendEquitySnapshot(input); }
    async recordInitialEquityBaseline(input) { return this.ledger.recordInitialEquityBaseline(input); }
    async getInitialEquityBaseline() { return this.ledger.getInitialEquityBaseline(); }
    async getLatestEquitySnapshotAt() { return this.ledger.getLatestEquitySnapshotAt(); }
    async getImportCheckpoint(streamKey) { return this.ledger.getImportCheckpoint(streamKey); }
    async backfillImportBaselineHighWater(streamKey,committedAt) { return this.ledger.backfillImportBaselineHighWater(streamKey,committedAt); }
    async getStrategyImportStreams() { return this.ledger.getStrategyImportStreams(); }
    async beginIncrementalRefresh(streamKey,committedAt) { return this.ledger.beginIncrementalRefresh(streamKey,committedAt); }
    async getIncrementalRefreshState(streamKey) { return this.ledger.getIncrementalRefreshState(streamKey); }
    async commitIncrementalPnlRefreshPage(input) { return this.ledger.commitIncrementalPnlRefreshPage(input); }
    async getRiskMetrics(input) { return this.ledger.getRiskMetrics(input); }
    async getFreeze() { return this.ledger.getFreeze(); }
  };
}
