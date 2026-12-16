import { OkxLiveExecutionLedger } from "./okx-live-execution-ledger.js";
import { createOkxLiveReadOnlySigner } from "./okx-live-readonly-signer.js";
import { createOkxLiveReadOnlyClient } from "./okx-live-readonly-client.js";
import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { createOkxLiveRiskStateProvider } from "./okx-live-risk-state-provider.js";
import { createOkxLiveOrderReconciler } from "./okx-live-order-reconciler.js";
import { createStrategyRiskMetricsProvider } from "./strategy-risk-metrics-provider.js";
import { createOkxLiveRiskWindowProvider } from "./okx-live-risk-window-provider.js";
import { syncOkxLiveEquitySnapshot } from "./okx-live-equity-snapshot.js";
import { loadOkxLivePreviewRiskPolicy } from "./okx-live-preview-risk-policy.js";

function fail(code) { throw new Error(code); }

/**
 * Builds the trusted reconciliation path from the dedicated Live GET-only key.
 * No general Live key, order signer, POST/DELETE client, or caller observation
 * is accepted by this boundary. Incomplete accounting/risk inputs fail closed.
 */
export function createOkxLiveTrustedReconciler({ env, ledger, clock = () => Date.now(), fetchImpl = globalThis.fetch, cryptoProvider = globalThis.crypto } = {}) {
  const credentials = {
    apiKey: env?.OKX_LIVE_READONLY_API_KEY,
    secretKey: env?.OKX_LIVE_READONLY_SECRET_KEY,
    passphrase: env?.OKX_LIVE_READONLY_PASSPHRASE
  };
  if (Object.values(credentials).some(value => typeof value !== "string" || !value.trim())) {
    fail("LIVE_READ_ONLY_CREDENTIALS_MISSING");
  }
  if (!ledger || typeof ledger.getRiskMetrics !== "function" || typeof clock !== "function" || typeof fetchImpl !== "function") {
    fail("LIVE_TRUSTED_RECONCILIATION_DEPENDENCIES_INVALID");
  }
  const policyResult = loadOkxLivePreviewRiskPolicy(env?.OKX_LIVE_RISK_POLICY_JSON);
  if (!policyResult.valid || policyResult.executable !== false || policyResult.enabled !== false) {
    fail("LIVE_PREVIEW_RISK_POLICY_INVALID");
  }
  const signer = createOkxLiveReadOnlySigner({ mode: "live", readOnly: true, ...credentials, cryptoProvider, clock });
  const accountClient = createOkxLiveReadOnlyClient({ mode: "live", readOnly: true, signer, fetchImpl, timeoutMs: 5000 });
  const publicClient = createOkxPublicSwapClient({ fetchImpl, timeoutMs: 5000 });
  const getRiskWindow = createOkxLiveRiskWindowProvider({ timezone: policyResult.policy.timezone, clock, maxSnapshotAgeMs: 5000 });
  const getStrategyRiskMetrics = createStrategyRiskMetricsProvider({
    ledger, getRiskWindow, initialEquityUsdt: policyResult.policy.capitalUsdt, clock
  });
  const syncRiskStateEquitySnapshot = accountSnapshot => syncOkxLiveEquitySnapshot({
    mode: "live", accountClient: { getAccountPositionRisk: async () => accountSnapshot },
    ledger, clock, maxExchangeSnapshotAgeMs: 5000
  });
  const getRiskState = createOkxLiveRiskStateProvider({
    mode: "live", accountClient, publicClient,
    getStrategyRiskMetrics, syncEquitySnapshot: syncRiskStateEquitySnapshot,
    clock, maxAccountSnapshotAgeMs: 5000, maxMarketDataAgeMs: policyResult.policy.maxMarketDataAgeMs,
    maxLeverage: policyResult.policy.maxLeverage
  });
  return createOkxLiveOrderReconciler({
    mode: "live", accountClient, getRiskState, ledger, clock, maxSnapshotAgeMs: 5000
  });
}
function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}
const validScope = value => typeof value === "string" && /^okx-live-reviewer-[a-z0-9-]{1,96}$/.test(value) && !value.includes("demo");
const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/**
 * Live-only OAuth/session ledger. It intentionally exposes no trading, order,
 * cancellation, alarm, or exchange-client methods.
 */
export function createOkxLiveReviewerLedgerRpcClass(DurableObjectBase, operationClock = () => Date.now(), trustedReconcilerFactory = createOkxLiveTrustedReconciler) {
  if (typeof DurableObjectBase !== "function" || typeof operationClock !== "function" || typeof trustedReconcilerFactory !== "function") fail("INVALID_LIVE_REVIEWER_LEDGER_CONFIGURATION");
  return class OkxLiveReviewerLedgerRpc extends DurableObjectBase {
    #executionCancellationAuthority;
    #executionMonitorRpcSecret;
    #reviewerSchemaReady;
    #env;
    #trustedReconcilerFactory;
    #trustedReconcilerPromise;
    #executionReconciliationInFlight = new Map();

    constructor(ctx, env) {
      super(ctx, env);
      const scopeId = env?.OKX_LIVE_REVIEWER_SCOPE_ID;
      if (!validScope(scopeId)) fail("INVALID_LIVE_REVIEWER_SCOPE");
      const sql = ctx?.storage?.sql;
      if (typeof ctx?.blockConcurrencyWhile !== "function" || !sql || typeof sql.exec !== "function" ||
          typeof ctx.storage.transactionSync !== "function") fail("LIVE_REVIEWER_STORAGE_REQUIRED");
      this.ctx = ctx;
      this.#env = env;
      this.#trustedReconcilerFactory = trustedReconcilerFactory;
      this.#executionMonitorRpcSecret = typeof env?.OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN === "string" &&
        env.OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN.length >= 40
        ? env.OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN : null;
      this.allowedSubjects = new Set(typeof env?.GOOGLE_LIVE_REVIEWER_SUBJECTS === "string"
        ? env.GOOGLE_LIVE_REVIEWER_SUBJECTS.split(",").map(value => value.trim()).filter(Boolean)
        : []);
      this.operationClock = operationClock;
      // Preserve the legacy readiness promise, but do not write reviewer or execution
      // schemas during cold start. Reviewer tables are initialized by reviewer RPCs only.
      this.ready = Promise.resolve();
      this.#reviewerSchemaReady = null;
      this.executionApprovalAuthority = Object.freeze({ capability: "okx-live-execution-reviewer-boundary" });
      this.#executionCancellationAuthority = Object.freeze({ capability: "okx-live-emergency-cancellation-boundary" });
      // Execution ledger initialization is lazy: diagnostics must not run DDL or migrations on cold start.
      this.executionLedgerReady = null;
    }

    #ensureReviewerSchema() {
      if (this.#reviewerSchemaReady) return;
      // SQLite exec is synchronous; the DO input gate prevents interleaving here.
      // Do not use blockConcurrencyWhile for per-request initialization.
      const sql = this.ctx.storage.sql;
      sql.exec("CREATE TABLE IF NOT EXISTS okx_live_oauth_transactions (state_hash TEXT PRIMARY KEY,cookie_hash TEXT NOT NULL,nonce TEXT NOT NULL,code_verifier TEXT NOT NULL,redirect_uri TEXT NOT NULL,expires_at INTEGER NOT NULL)");
      sql.exec("CREATE TABLE IF NOT EXISTS okx_live_oauth_admission (bucket TEXT PRIMARY KEY,window_started_at INTEGER NOT NULL,request_count INTEGER NOT NULL)");
      sql.exec("CREATE TABLE IF NOT EXISTS okx_live_reviewer_sessions (session_hash TEXT PRIMARY KEY,subject TEXT NOT NULL,created_at INTEGER NOT NULL,absolute_expires_at INTEGER NOT NULL,idle_expires_at INTEGER NOT NULL,revoked_at INTEGER)");
      this.#reviewerSchemaReady = true;
    }

    #transaction(callback, now = this.operationClock()) {
      const storage = this.ctx.storage;
      return storage.transactionSync(() => {
        if (Number.isSafeInteger(now) && now > 0) {
          storage.sql.exec("DELETE FROM okx_live_oauth_transactions WHERE expires_at <= ?", now);
          storage.sql.exec("DELETE FROM okx_live_reviewer_sessions WHERE absolute_expires_at <= ?", now);
        }
        return callback(storage.sql);
      });
    }

    async admitOAuthStart({ now, bucket } = {}) {
      this.#ensureReviewerSchema();
      if (!Number.isSafeInteger(now) || now <= 0 || !validHash(bucket)) fail("INVALID_LIVE_OAUTH_ADMISSION");
      return this.#transaction(sql => {
        const windowMs = 10 * 60 * 1000, limit = 5, maxActiveBuckets = 1000;
        sql.exec("DELETE FROM okx_live_oauth_admission WHERE window_started_at <= ?", now - windowMs);
        const row = sql.exec("SELECT window_started_at,request_count FROM okx_live_oauth_admission WHERE bucket = ?", bucket).toArray()[0];
        if (row && now < row.window_started_at + windowMs) {
          if (row.request_count >= limit) return { allowed: false, retryAt: row.window_started_at + windowMs };
          sql.exec("UPDATE okx_live_oauth_admission SET request_count=request_count+1 WHERE bucket = ?", bucket);
          return { allowed: true, retryAt: row.window_started_at + windowMs };
        }
        const active = sql.exec("SELECT COUNT(*) AS count,MIN(window_started_at) AS oldest FROM okx_live_oauth_admission WHERE window_started_at > ?", now - windowMs).toArray()[0] || {};
        if ((active.count || 0) >= maxActiveBuckets) {
          return { allowed: false, retryAt: Number.isSafeInteger(active.oldest) ? active.oldest + windowMs : now + windowMs };
        }
        sql.exec("INSERT INTO okx_live_oauth_admission (bucket,window_started_at,request_count) VALUES (?,?,1) ON CONFLICT(bucket) DO UPDATE SET window_started_at=excluded.window_started_at,request_count=1", bucket, now);
        return { allowed: true, retryAt: now + windowMs };
      }, now);
    }

    async createOAuthTransaction(input = {}) {
      this.#ensureReviewerSchema();
      const { stateHash, cookieHash, nonce, codeVerifier, redirectUri, now, expiresAt } = input;
      if (!validHash(stateHash) || !validHash(cookieHash) ||
          typeof nonce !== "string" || !/^[A-Za-z0-9._~-]{16,256}$/.test(nonce) ||
          typeof codeVerifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier) ||
          typeof redirectUri !== "string" || redirectUri.length > 2048 ||
          !Number.isSafeInteger(now) || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt - now > 10 * 60 * 1000) fail("INVALID_LIVE_OAUTH_TRANSACTION");
      return this.#transaction(sql => {
        const existing = sql.exec("SELECT expires_at FROM okx_live_oauth_transactions WHERE state_hash = ?", stateHash).toArray()[0];
        if (existing && existing.expires_at > now) fail("LIVE_OAUTH_TRANSACTION_EXISTS");
        sql.exec("DELETE FROM okx_live_oauth_transactions WHERE state_hash = ?", stateHash);
        sql.exec("INSERT INTO okx_live_oauth_transactions (state_hash,cookie_hash,nonce,code_verifier,redirect_uri,expires_at) VALUES (?,?,?,?,?,?)",
          stateHash, cookieHash, nonce, codeVerifier, redirectUri, expiresAt);
        return { created: true };
      }, now);
    }

    async consumeOAuthTransaction({ stateHash, cookieHash, now } = {}) {
      this.#ensureReviewerSchema();
      if (!validHash(stateHash) || !validHash(cookieHash) || !Number.isSafeInteger(now)) fail("INVALID_LIVE_OAUTH_TRANSACTION_LOOKUP");
      return this.#transaction(sql => {
        const row = sql.exec("SELECT cookie_hash,nonce,code_verifier,redirect_uri,expires_at FROM okx_live_oauth_transactions WHERE state_hash = ?", stateHash).toArray()[0];
        if (!row || row.cookie_hash !== cookieHash) return null;
        sql.exec("DELETE FROM okx_live_oauth_transactions WHERE state_hash = ?", stateHash);
        if (!Number.isSafeInteger(row.expires_at) || now >= row.expires_at) return null;
        return { nonce: row.nonce, codeVerifier: row.code_verifier, redirectUri: row.redirect_uri, expiresAt: row.expires_at };
      }, now);
    }

    async createReviewerSession({ sessionHash, subject, createdAt, now, absoluteExpiresAt, idleExpiresAt } = {}) {
      this.#ensureReviewerSchema();
      if (!validHash(sessionHash) || typeof subject !== "string" || !subject.trim() || subject.length > 256 ||
          !this.allowedSubjects.has(subject) || !Number.isSafeInteger(now) || createdAt !== now ||
          !Number.isSafeInteger(absoluteExpiresAt) || absoluteExpiresAt <= now || absoluteExpiresAt - now > 12 * 60 * 60 * 1000 ||
          !Number.isSafeInteger(idleExpiresAt) || idleExpiresAt <= now || idleExpiresAt > absoluteExpiresAt) fail("INVALID_LIVE_REVIEWER_SESSION");
      return this.#transaction(sql => {
        const existing = sql.exec("SELECT session_hash FROM okx_live_reviewer_sessions WHERE session_hash = ?", sessionHash).toArray()[0];
        if (existing) fail("LIVE_REVIEWER_SESSION_EXISTS");
        sql.exec("INSERT INTO okx_live_reviewer_sessions (session_hash,subject,created_at,absolute_expires_at,idle_expires_at,revoked_at) VALUES (?,?,?,?,?,NULL)",
          sessionHash, subject, createdAt, absoluteExpiresAt, idleExpiresAt);
        return { created: true };
      }, now);
    }

    async resolveReviewerSession({ sessionHash, now } = {}) {
      this.#ensureReviewerSchema();
      if (!validHash(sessionHash) || !Number.isSafeInteger(now)) fail("INVALID_LIVE_REVIEWER_SESSION_LOOKUP");
      return this.#transaction(sql => {
        const row = sql.exec("SELECT subject,created_at,absolute_expires_at,idle_expires_at,revoked_at FROM okx_live_reviewer_sessions WHERE session_hash = ?", sessionHash).toArray()[0];
        if (!row || row.revoked_at !== null || !this.allowedSubjects.has(row.subject) ||
            now >= row.idle_expires_at || now >= row.absolute_expires_at) return null;
        return { subject: row.subject, createdAt: row.created_at, absoluteExpiresAt: row.absolute_expires_at, idleExpiresAt: row.idle_expires_at };
      }, now);
    }

    async touchReviewerSession({ sessionHash } = {}) {
      this.#ensureReviewerSchema();
      if (!validHash(sessionHash)) fail("INVALID_LIVE_REVIEWER_SESSION_TOUCH");
      const now = this.operationClock();
      if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_LIVE_REVIEWER_CLOCK");
      return this.#transaction(sql => {
        const row = sql.exec("SELECT subject,created_at,absolute_expires_at,idle_expires_at,revoked_at FROM okx_live_reviewer_sessions WHERE session_hash = ?", sessionHash).toArray()[0];
        if (!row || row.revoked_at !== null || !this.allowedSubjects.has(row.subject) || now >= row.idle_expires_at || now >= row.absolute_expires_at) return null;
        const idleExpiresAt = Math.min(now + 30 * 60 * 1000, row.absolute_expires_at);
        sql.exec("UPDATE okx_live_reviewer_sessions SET idle_expires_at = ? WHERE session_hash = ?", idleExpiresAt, sessionHash);
        return { subject: row.subject, createdAt: row.created_at, absoluteExpiresAt: row.absolute_expires_at, idleExpiresAt };
      }, now);
    }

    async revokeReviewerSession({ sessionHash, now } = {}) {
      this.#ensureReviewerSchema();
      if (!validHash(sessionHash) || !Number.isSafeInteger(now)) fail("INVALID_LIVE_REVIEWER_SESSION_REVOCATION");
      return this.#transaction(sql => {
        const row = sql.exec("SELECT revoked_at FROM okx_live_reviewer_sessions WHERE session_hash = ?", sessionHash).toArray()[0];
        if (!row) return { revoked: false };
        if (row.revoked_at === null) sql.exec("UPDATE okx_live_reviewer_sessions SET revoked_at = ? WHERE session_hash = ?", now, sessionHash);
        return { revoked: true };
      }, now);
    }

    async #verifiedExecutionReviewer(sessionSecret) {
      if (typeof sessionSecret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(sessionSecret)) {
        fail("GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED");
      }
      try {
        const digest = await globalThis.crypto.subtle.digest(
          "SHA-256", new TextEncoder().encode("okx-google-reviewer-session:v1:" + sessionSecret)
        );
        const sessionHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
        const session = await this.resolveReviewerSession({ sessionHash, now: this.operationClock() });
        if (!session || !this.allowedSubjects.has(session.subject)) fail("GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED");
        return session.subject;
      } catch {
        fail("GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED");
      }
    }

    async #getExecutionLedger() {
      if (!this.executionLedgerReady) {
        this.executionLedgerReady = this.ready.then(() => {
          const executionScopeId = this.#env?.OKX_LIVE_EXECUTION_SCOPE_ID;
          if (executionScopeId === undefined || executionScopeId === null || executionScopeId === "") return null;
          if (typeof executionScopeId !== "string" || !/^okx-live-execution-[a-z0-9-]{1,96}$/.test(executionScopeId)) {
            fail("INVALID_LIVE_EXECUTION_SCOPE");
          }
          this.executionLedger = new OkxLiveExecutionLedger(this.ctx, {
            scopeId: executionScopeId,
            cryptoProvider: globalThis.crypto,
            clock: this.operationClock,
            approvalAuthority: this.executionApprovalAuthority,
            cancellationAuthority: this.#executionCancellationAuthority
          });
          return this.executionLedger;
        });
      }
      const ledger = await this.executionLedgerReady;
      if (!ledger) fail("LIVE_EXECUTION_LEDGER_NOT_CONFIGURED");
      return ledger;
    }

    async #getTrustedExecutionReconciler() {
      if (!this.#trustedReconcilerPromise) {
        this.#trustedReconcilerPromise = this.#getExecutionLedger().then(ledger =>
          this.#trustedReconcilerFactory({ env: this.#env, ledger, clock: this.operationClock })
        );
      }
      try {
        return await this.#trustedReconcilerPromise;
      } catch (error) {
        this.#trustedReconcilerPromise = null;
        throw error;
      }
    }

    async createExecutionIntent(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      const ledger = await this.#getExecutionLedger();
      return ledger.createIntent({ ...safeInput, createdBy: reviewer });
    }

    async approveExecutionIntent(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      const ledger = await this.#getExecutionLedger();
      return ledger.approveIntent({ ...safeInput, reviewer, authority: this.executionApprovalAuthority });
    }

    async rejectExecutionIntent(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      const ledger = await this.#getExecutionLedger();
      return ledger.rejectIntent({ ...safeInput, reviewer, authority: this.executionApprovalAuthority });
    }

    async claimExecutionSubmission(input) { return (await this.#getExecutionLedger()).claimSubmission(input); }
    async recordExecutionSubmissionOutcome(input) { return (await this.#getExecutionLedger()).recordSubmissionOutcome(input); }
    async recordExecutionReconciliation(input = {}) {
      if (!constantTimeEqual(input?.internalRpcSecret, this.#executionMonitorRpcSecret)) {
        fail("LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED");
      }
      if (Object.hasOwn(input, "observation")) {
        fail("LIVE_CALLER_RECONCILIATION_OBSERVATION_NOT_ACCEPTED");
      }
      if (typeof input?.intentId !== "string" || !input.intentId.trim() || input.intentId.length > 128) {
        fail("INVALID_INTENT_ID");
      }
      const intentId = input.intentId;
      const inFlight = this.#executionReconciliationInFlight.get(intentId);
      if (inFlight) return inFlight;

      const reconciliation = (async () => {
        const ledger = await this.#getExecutionLedger();
        let reconciler;
        try {
          reconciler = await this.#getTrustedExecutionReconciler();
        } catch {
          await ledger.freezeScope({ intentId, reason: "TRUSTED_RECONCILIATION_UNAVAILABLE", now: this.operationClock() });
          fail("LIVE_TRUSTED_RECONCILIATION_UNAVAILABLE");
        }
        if (reconciler?.mode !== "live" || reconciler?.readOnly !== true || typeof reconciler.reconcileIntent !== "function") {
          await ledger.freezeScope({ intentId, reason: "TRUSTED_RECONCILIATION_UNAVAILABLE", now: this.operationClock() });
          fail("LIVE_TRUSTED_RECONCILER_REQUIRED");
        }
        return reconciler.reconcileIntent(intentId);
      })();
      this.#executionReconciliationInFlight.set(intentId, reconciliation);
      try {
        return await reconciliation;
      } finally {
        if (this.#executionReconciliationInFlight.get(intentId) === reconciliation) {
          this.#executionReconciliationInFlight.delete(intentId);
        }
      }
    }
    async freezeExecutionScope(input) { return (await this.#getExecutionLedger()).freezeScope(input); }
    async deferExecutionReconciliation(input = {}) {
      if (!constantTimeEqual(input?.internalRpcSecret, this.#executionMonitorRpcSecret)) {
        fail("LIVE_EXECUTION_RECONCILIATION_AUTH_REQUIRED");
      }
      if (typeof input?.intentId !== "string" || !input.intentId.trim() || input.intentId.length > 128) {
        fail("INVALID_INTENT_ID");
      }
      const { internalRpcSecret, now, ...safeInput } = input;
      // The Durable Object owns the retry clock; RPC callers cannot defer work
      // by supplying a future timestamp.
      return (await this.#getExecutionLedger()).deferReconciliation({
        ...safeInput,
        now: this.operationClock()
      });
    }
    async recoverAbandonedExecutionSubmissions(input) { return (await this.#getExecutionLedger()).recoverAbandonedSubmissions(input); }
    async listExecutionReconciliationCandidates(input) { return (await this.#getExecutionLedger()).listReconciliationCandidates(input); }
    async getExecutionIntent(intentId) { return (await this.#getExecutionLedger()).getIntent(intentId); }
    async getExecutionEvents(intentId) { return (await this.#getExecutionLedger()).getEvents(intentId); }
    async getExecutionReconciliations(intentId) { return (await this.#getExecutionLedger()).getReconciliations(intentId); }
    getExecutionDiagnosticsSnapshot() {
      const scopeId = this.#env?.OKX_LIVE_EXECUTION_SCOPE_ID;
      if (scopeId !== "okx-live-execution-preview-v1") fail("INVALID_LIVE_EXECUTION_SCOPE");
      const sql = this.ctx.storage.sql;
      const now = this.operationClock();
      if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_LEDGER_CLOCK");
      const operatorStop = sql.exec(
        "SELECT reason FROM okx_live_operator_kill_switch WHERE scope_id=?", scopeId
      ).toArray()[0];
      const freezeRow = sql.exec(
        "SELECT frozen,reason FROM okx_live_execution_freeze WHERE scope_id=?", scopeId
      ).toArray()[0];
      const freeze = operatorStop
        ? { frozen: true, reason: operatorStop.reason }
        : { frozen: freezeRow?.frozen === 1, reason: freezeRow?.reason ?? null };
      const baselineRow = sql.exec(
        "SELECT baseline_id,occurred_at,equity_usdt,source,source_ref FROM okx_live_strategy_equity_baseline WHERE scope_id=?",
        scopeId
      ).toArray()[0];
      const nextRow = sql.exec(
        "SELECT MIN(CASE WHEN next_reconcile_at IS NULL THEN ? ELSE next_reconcile_at END) AS next_at FROM okx_live_execution_intents WHERE scope_id=? AND state IN (?,?,?,?,?,?,?,?,?) AND (state NOT IN (?,?,?) OR reserved_notional_usdt>0 OR COALESCE((SELECT json_extract(r.observation_json,'$.positionNotionalUsdt') FROM okx_live_execution_reconciliations r WHERE r.scope_id=okx_live_execution_intents.scope_id AND r.intent_id=okx_live_execution_intents.intent_id ORDER BY r.observed_at DESC,r.observation_id DESC LIMIT 1),0)>0 OR COALESCE((SELECT f.frozen FROM okx_live_execution_freeze f WHERE f.scope_id=okx_live_execution_intents.scope_id),0)=1 OR EXISTS(SELECT 1 FROM okx_live_execution_freeze_owners o WHERE o.scope_id=okx_live_execution_intents.scope_id AND o.intent_id=okx_live_execution_intents.intent_id)) AND (next_reconcile_at IS NOT NULL OR state<>?)",
        now,scopeId,"SUBMITTING","UNKNOWN","ACKNOWLEDGED","PARTIALLY_FILLED","PARTIALLY_FILLED_UNPROTECTED",
        "PROTECTION_FAILED","FILLED","CANCELED","REJECTED","FILLED","CANCELED","REJECTED","SUBMITTING"
      ).toArray()[0];
      const streams = sql.exec(
        "SELECT stream_key,cursor_bill_id,complete,updated_at,pages_committed,rows_committed FROM okx_live_strategy_import_streams WHERE scope_id=? ORDER BY stream_key",
        scopeId
      ).toArray().map(row => ({
        streamKey: row.stream_key, cursorBillId: row.cursor_bill_id, complete: row.complete === 1,
        updatedAt: row.updated_at, pagesCommitted: row.pages_committed, rowsCommitted: row.rows_committed
      }));
      return {
        freeze,
        baseline: baselineRow ? { baselineId: baselineRow.baseline_id, occurredAt: baselineRow.occurred_at,
          equityUsdt: baselineRow.equity_usdt, source: baselineRow.source, sourceRef: baselineRow.source_ref } : null,
        nextReconciliationAt: nextRow?.next_at ?? null,
        streams
      };
    }
    async getExecutionFreeze() { return (await this.#getExecutionLedger()).getFreeze(); }
    async activateExecutionOperatorKillSwitch(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      return (await this.#getExecutionLedger()).activateOperatorKillSwitch({
        ...safeInput, actor: reviewer, authority: this.executionApprovalAuthority
      });
    }
    async getExecutionRiskMetrics(input) { return (await this.#getExecutionLedger()).getRiskMetrics(input); }
    async getExecutionInitialEquityBaseline() { return (await this.#getExecutionLedger()).getInitialEquityBaseline(); }
    async getExecutionNextReconciliationAt() { return (await this.#getExecutionLedger()).getNextReconciliationAt(); }
    async recordExecutionInitialEquityBaseline(input) { return (await this.#getExecutionLedger()).recordInitialEquityBaseline(input); }
    async appendExecutionEquitySnapshot(input) { return (await this.#getExecutionLedger()).appendEquitySnapshot(input); }
    async getExecutionImportCheckpoint(streamKey) { return (await this.#getExecutionLedger()).getImportCheckpoint(streamKey); }
    async commitExecutionPnlImportPage(input) { return (await this.#getExecutionLedger()).commitRealizedPnlImportPage(input); }
    async backfillExecutionImportBaselineHighWater(streamKey, committedAt) { return (await this.#getExecutionLedger()).backfillImportBaselineHighWater(streamKey, committedAt); }
    async getExecutionImportBaselineBackfillAudit(streamKey) { return (await this.#getExecutionLedger()).getImportBaselineBackfillAudit(streamKey); }
    async getExecutionLatestEquitySnapshotAt() { return (await this.#getExecutionLedger()).getLatestEquitySnapshotAt(); }
    async getExecutionStrategyImportStreams() { return (await this.#getExecutionLedger()).getStrategyImportStreams(); }
    async getExecutionIncrementalRefreshState(streamKey) { return (await this.#getExecutionLedger()).getIncrementalRefreshState(streamKey); }
    async beginExecutionIncrementalRefresh(streamKey, committedAt) { return (await this.#getExecutionLedger()).beginIncrementalRefresh(streamKey, committedAt); }
    async commitExecutionIncrementalPnlRefreshPage(input) { return (await this.#getExecutionLedger()).commitIncrementalPnlRefreshPage(input); }
  };
}
