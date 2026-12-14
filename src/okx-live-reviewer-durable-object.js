import { OkxLiveExecutionLedger } from "./okx-live-execution-ledger.js";
import { matchesOkxLiveInternalRpcCapability } from "./okx-live-internal-rpc-capability.js";

function fail(code) { throw new Error(code); }
const validScope = value => typeof value === "string" && /^okx-live-reviewer-[a-z0-9-]{1,96}$/.test(value) && !value.includes("demo");
const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/**
 * Live reviewer session ledger and execution Durable Object RPC boundary.
 * Reviewer-authenticated RPCs create/approve/reject intents and operate the
 * emergency kill switch/cancellation workflow. Internal execution submission,
 * reconciliation, freeze and accounting RPCs require the internal capability.
 * This class does not expose an HTTP route or directly submit exchange orders.
 */
export function createOkxLiveReviewerLedgerRpcClass(DurableObjectBase, operationClock = () => Date.now()) {
  if (typeof DurableObjectBase !== "function" || typeof operationClock !== "function") fail("INVALID_LIVE_REVIEWER_LEDGER_CONFIGURATION");
  return class OkxLiveReviewerLedgerRpc extends DurableObjectBase {
    #executionCancellationAuthority;
    #internalRpcSecret;

    constructor(ctx, env) {
      super(ctx, env);
      const scopeId = env?.OKX_LIVE_REVIEWER_SCOPE_ID;
      if (!validScope(scopeId)) fail("INVALID_LIVE_REVIEWER_SCOPE");
      const sql = ctx?.storage?.sql;
      if (typeof ctx?.blockConcurrencyWhile !== "function" || !sql || typeof sql.exec !== "function" ||
          typeof ctx.storage.transactionSync !== "function") fail("LIVE_REVIEWER_STORAGE_REQUIRED");
      this.ctx = ctx;
      this.#internalRpcSecret = env?.OKX_LIVE_INTERNAL_RPC_SECRET;
      this.allowedSubjects = new Set(typeof env?.GOOGLE_LIVE_REVIEWER_SUBJECTS === "string"
        ? env.GOOGLE_LIVE_REVIEWER_SUBJECTS.split(",").map(value => value.trim()).filter(Boolean)
        : []);
      this.operationClock = operationClock;
      this.ready = ctx.blockConcurrencyWhile(() => {
        sql.exec("CREATE TABLE IF NOT EXISTS okx_live_oauth_transactions (state_hash TEXT PRIMARY KEY,cookie_hash TEXT NOT NULL,nonce TEXT NOT NULL,code_verifier TEXT NOT NULL,redirect_uri TEXT NOT NULL,expires_at INTEGER NOT NULL)");
        sql.exec("CREATE TABLE IF NOT EXISTS okx_live_oauth_admission (bucket TEXT PRIMARY KEY,window_started_at INTEGER NOT NULL,request_count INTEGER NOT NULL)");
        sql.exec("CREATE TABLE IF NOT EXISTS okx_live_reviewer_sessions (session_hash TEXT PRIMARY KEY,subject TEXT NOT NULL,created_at INTEGER NOT NULL,absolute_expires_at INTEGER NOT NULL,idle_expires_at INTEGER NOT NULL,revoked_at INTEGER)");
        sql.exec("CREATE TABLE IF NOT EXISTS okx_live_reviewer_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL)");
        const sessionColumns = sql.exec("PRAGMA table_info(okx_live_reviewer_sessions)").toArray();
        if (!sessionColumns.some(column => column.name === "issuer_guard_version")) {
          sql.exec("ALTER TABLE okx_live_reviewer_sessions ADD COLUMN issuer_guard_version TEXT");
        }
        ctx.storage.transactionSync(() => {
          const marker = sql.exec("SELECT value FROM okx_live_reviewer_meta WHERE key = ?", "session_issuer_guard_v1").toArray()[0];
          if (!marker) {
            sql.exec("DELETE FROM okx_live_reviewer_sessions");
            sql.exec("INSERT INTO okx_live_reviewer_meta (key,value) VALUES (?,?)", "session_issuer_guard_v1", "1");
          }
        });
      });
      this.executionApprovalAuthority = Object.freeze({ capability: "okx-live-execution-reviewer-boundary" });
      this.#executionCancellationAuthority = Object.freeze({ capability: "okx-live-emergency-cancellation-boundary" });
      this.executionLedgerReady = this.ready.then(() => {
        const executionScopeId = env?.OKX_LIVE_EXECUTION_SCOPE_ID;
        if (executionScopeId === undefined || executionScopeId === null || executionScopeId === "") return null;
        if (typeof executionScopeId !== "string" || !/^okx-live-execution-[a-z0-9-]{1,96}$/.test(executionScopeId)) {
          fail("INVALID_LIVE_EXECUTION_SCOPE");
        }
        this.executionScopeId = executionScopeId;
        this.executionLedger = new OkxLiveExecutionLedger(ctx, {
          scopeId: executionScopeId,
          cryptoProvider: globalThis.crypto,
          clock: operationClock,
          approvalAuthority: this.executionApprovalAuthority,
          cancellationAuthority: this.#executionCancellationAuthority
        });
        return this.executionLedger;
      });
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
      await this.ready;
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
      await this.ready;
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
      await this.ready;
      if (!validHash(stateHash) || !validHash(cookieHash) || !Number.isSafeInteger(now)) fail("INVALID_LIVE_OAUTH_TRANSACTION_LOOKUP");
      return this.#transaction(sql => {
        const row = sql.exec("SELECT cookie_hash,nonce,code_verifier,redirect_uri,expires_at FROM okx_live_oauth_transactions WHERE state_hash = ?", stateHash).toArray()[0];
        if (!row || row.cookie_hash !== cookieHash) return null;
        sql.exec("DELETE FROM okx_live_oauth_transactions WHERE state_hash = ?", stateHash);
        if (!Number.isSafeInteger(row.expires_at) || now >= row.expires_at) return null;
        return { nonce: row.nonce, codeVerifier: row.code_verifier, redirectUri: row.redirect_uri, expiresAt: row.expires_at };
      }, now);
    }

    async createReviewerSession({ sessionHash, subject, createdAt, now, absoluteExpiresAt, idleExpiresAt } = {}, internalRpcCapability) {
      await this.ready;
      if (!matchesOkxLiveInternalRpcCapability(internalRpcCapability, this.#internalRpcSecret)) fail("LIVE_INTERNAL_RPC_UNAUTHORIZED");
      if (!validHash(sessionHash) || typeof subject !== "string" || !subject.trim() || subject.length > 256 ||
          !this.allowedSubjects.has(subject) || !Number.isSafeInteger(now) || createdAt !== now ||
          !Number.isSafeInteger(absoluteExpiresAt) || absoluteExpiresAt <= now || absoluteExpiresAt - now > 12 * 60 * 60 * 1000 ||
          !Number.isSafeInteger(idleExpiresAt) || idleExpiresAt <= now || idleExpiresAt > absoluteExpiresAt) fail("INVALID_LIVE_REVIEWER_SESSION");
      return this.#transaction(sql => {
        const existing = sql.exec("SELECT session_hash FROM okx_live_reviewer_sessions WHERE session_hash = ?", sessionHash).toArray()[0];
        if (existing) fail("LIVE_REVIEWER_SESSION_EXISTS");
        sql.exec("INSERT INTO okx_live_reviewer_sessions (session_hash,subject,created_at,absolute_expires_at,idle_expires_at,revoked_at,issuer_guard_version) VALUES (?,?,?,?,?,NULL,?)",
          sessionHash, subject, createdAt, absoluteExpiresAt, idleExpiresAt, "v1");
        return { created: true };
      }, now);
    }

    async resolveReviewerSession({ sessionHash, now } = {}) {
      await this.ready;
      if (!validHash(sessionHash) || !Number.isSafeInteger(now)) fail("INVALID_LIVE_REVIEWER_SESSION_LOOKUP");
      return this.#transaction(sql => {
        const row = sql.exec("SELECT subject,created_at,absolute_expires_at,idle_expires_at,revoked_at,issuer_guard_version FROM okx_live_reviewer_sessions WHERE session_hash = ?", sessionHash).toArray()[0];
        if (!row || row.issuer_guard_version !== "v1" || row.revoked_at !== null || !this.allowedSubjects.has(row.subject) ||
            now >= row.idle_expires_at || now >= row.absolute_expires_at) return null;
        return { subject: row.subject, createdAt: row.created_at, absoluteExpiresAt: row.absolute_expires_at, idleExpiresAt: row.idle_expires_at };
      }, now);
    }

    async touchReviewerSession({ sessionHash } = {}) {
      await this.ready;
      if (!validHash(sessionHash)) fail("INVALID_LIVE_REVIEWER_SESSION_TOUCH");
      const now = this.operationClock();
      if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_LIVE_REVIEWER_CLOCK");
      return this.#transaction(sql => {
        const row = sql.exec("SELECT subject,created_at,absolute_expires_at,idle_expires_at,revoked_at,issuer_guard_version FROM okx_live_reviewer_sessions WHERE session_hash = ?", sessionHash).toArray()[0];
        if (!row || row.issuer_guard_version !== "v1" || row.revoked_at !== null || !this.allowedSubjects.has(row.subject) || now >= row.idle_expires_at || now >= row.absolute_expires_at) return null;
        const idleExpiresAt = Math.min(now + 30 * 60 * 1000, row.absolute_expires_at);
        sql.exec("UPDATE okx_live_reviewer_sessions SET idle_expires_at = ? WHERE session_hash = ?", idleExpiresAt, sessionHash);
        return { subject: row.subject, createdAt: row.created_at, absoluteExpiresAt: row.absolute_expires_at, idleExpiresAt };
      }, now);
    }

    async revokeReviewerSession({ sessionHash, now } = {}) {
      await this.ready;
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
      const ledger = await this.executionLedgerReady;
      if (!ledger) fail("LIVE_EXECUTION_LEDGER_NOT_CONFIGURED");
      return ledger;
    }

    #assertInternalRpcCapability(capability) {
      if (!matchesOkxLiveInternalRpcCapability(capability, this.#internalRpcSecret)) {
        fail("LIVE_INTERNAL_RPC_UNAUTHORIZED");
      }
    }

    async createExecutionIntent(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      const ledger = await this.executionLedgerReady;
      return ledger.createIntent({ ...safeInput, createdBy: reviewer });
    }

    async approveExecutionIntent(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      const ledger = await this.executionLedgerReady;
      return ledger.approveIntent({ ...safeInput, reviewer, authority: this.executionApprovalAuthority });
    }

    async rejectExecutionIntent(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      const ledger = await this.executionLedgerReady;
      return ledger.rejectIntent({ ...safeInput, reviewer, authority: this.executionApprovalAuthority });
    }

    async claimExecutionSubmission(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).claimSubmission(input); }
    async recordExecutionSubmissionOutcome(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).recordSubmissionOutcome(input); }
    async recordExecutionReconciliation(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).recordReconciliation(input); }
    async freezeExecutionScope(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).freezeScope(input); }
    async deferExecutionReconciliation(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).deferReconciliation(input); }
    async recoverAbandonedExecutionSubmissions(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).recoverAbandonedSubmissions(input); }
    async listExecutionReconciliationCandidates(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).listReconciliationCandidates(input); }
    async getExecutionIntent(intentId, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getIntent(intentId); }
    async getExecutionEvents(intentId, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getEvents(intentId); }
    async getExecutionReconciliations(intentId, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getReconciliations(intentId); }
    async getExecutionFreeze(capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getFreeze(); }
    async activateExecutionOperatorKillSwitch(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      return (await this.#getExecutionLedger()).activateOperatorKillSwitch({
        ...safeInput, actor: reviewer, authority: this.executionApprovalAuthority
      });
    }
    async claimExecutionCancellation(input = {}) {
      const reviewer = await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      if (safeInput.confirmationPhrase !== "CANCEL " + safeInput.intentId) fail("CANCELLATION_CONFIRMATION_REQUIRED");
      const serverNow = this.operationClock();
      if (!Number.isSafeInteger(serverNow) || serverNow <= 0) fail("INVALID_CLOCK");
      return (await this.#getExecutionLedger()).claimCancellation({
        ...safeInput, reviewer, authority: this.#executionCancellationAuthority, emergencyStopRequired: true,
        now: serverNow, maxSnapshotAgeMs: 5000
      });
    }
    async recordExecutionCancellationOutcome(input = {}) {
      await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      const serverNow = this.operationClock();
      if (!Number.isSafeInteger(serverNow) || serverNow <= 0) fail("INVALID_CLOCK");
      return (await this.#getExecutionLedger()).recordCancellationOutcome({
        ...safeInput, authority: this.#executionCancellationAuthority, now: serverNow
      });
    }
    async recordExecutionCancellationVerification(input = {}) {
      await this.#verifiedExecutionReviewer(input.sessionSecret);
      const { sessionSecret, ...safeInput } = input;
      const serverNow = this.operationClock();
      if (!Number.isSafeInteger(serverNow) || serverNow <= 0) fail("INVALID_CLOCK");
      return (await this.#getExecutionLedger()).recordCancellationVerification({
        ...safeInput, authority: this.#executionCancellationAuthority, now: serverNow
      });
    }
    async getExecutionRiskMetrics(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getRiskMetrics(input); }
    async getExecutionAccountIdentity(capability) {
      this.#assertInternalRpcCapability(capability);
      await this.#getExecutionLedger();
      const key = "live_account_uid:" + this.executionScopeId;
      const row = this.ctx.storage.sql.exec("SELECT value FROM okx_live_reviewer_meta WHERE key = ?", key).toArray()[0];
      if (!row) return null;
      let parsed;
      try { parsed = JSON.parse(row.value); } catch { fail("LIVE_ACCOUNT_IDENTITY_RECORD_INVALID"); }
      if (!parsed || typeof parsed.accountUid !== "string" || !/^\d{1,24}$/.test(parsed.accountUid)) fail("LIVE_ACCOUNT_IDENTITY_RECORD_INVALID");
      return { accountUid: parsed.accountUid };
    }
    async bindExecutionAccountIdentity({ accountUid, legacyAccountUid } = {}, capability) {
      this.#assertInternalRpcCapability(capability);
      await this.#getExecutionLedger();
      if (typeof accountUid !== "string" || !/^\d{1,24}$/.test(accountUid)) fail("LIVE_ACCOUNT_IDENTITY_UNVERIFIED");
      if (legacyAccountUid !== undefined && (typeof legacyAccountUid !== "string" || !/^\d{1,24}$/.test(legacyAccountUid) || accountUid !== legacyAccountUid)) fail("LIVE_ACCOUNT_IDENTITY_MISMATCH");
      const key = "live_account_uid:" + this.executionScopeId;
      return this.ctx.storage.transactionSync(() => {
        const row = this.ctx.storage.sql.exec("SELECT value FROM okx_live_reviewer_meta WHERE key = ?", key).toArray()[0];
        if (row) {
          let parsed;
          try { parsed = JSON.parse(row.value); } catch { fail("LIVE_ACCOUNT_IDENTITY_RECORD_INVALID"); }
          if (parsed?.accountUid !== accountUid) fail("LIVE_ACCOUNT_IDENTITY_MISMATCH");
          return { bound: false, accountUid };
        }
        this.ctx.storage.sql.exec("INSERT INTO okx_live_reviewer_meta (key,value) VALUES (?,?)", key, JSON.stringify({ accountUid }));
        return { bound: true, accountUid };
      });
    }
    async getExecutionInitialEquityBaseline(capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getInitialEquityBaseline(); }
    async getExecutionNextReconciliationAt(capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getNextReconciliationAt(); }
    async recordExecutionInitialEquityBaseline(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).recordInitialEquityBaseline(input); }
    async appendExecutionEquitySnapshot(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).appendEquitySnapshot(input); }
    async getExecutionImportCheckpoint(streamKey, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getImportCheckpoint(streamKey); }
    async commitExecutionPnlImportPage(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).commitRealizedPnlImportPage(input); }
    async backfillExecutionImportBaselineHighWater(streamKey, committedAt, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).backfillImportBaselineHighWater(streamKey, committedAt); }
    async getExecutionImportBaselineBackfillAudit(streamKey, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getImportBaselineBackfillAudit(streamKey); }
    async getExecutionLatestEquitySnapshotAt(capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getLatestEquitySnapshotAt(); }
    async getExecutionStrategyImportStreams(capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getStrategyImportStreams(); }
    async getExecutionIncrementalRefreshState(streamKey, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).getIncrementalRefreshState(streamKey); }
    async beginExecutionIncrementalRefresh(streamKey, committedAt, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).beginIncrementalRefresh(streamKey, committedAt); }
    async commitExecutionIncrementalPnlRefreshPage(input, capability) { this.#assertInternalRpcCapability(capability); return (await this.#getExecutionLedger()).commitIncrementalPnlRefreshPage(input); }
  };
}
