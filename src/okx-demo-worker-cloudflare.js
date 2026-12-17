import { DurableObject } from "cloudflare:workers";
import worker from "./okx-demo-worker.js";
import { createOkxDemoBacktestJobLedgerRpcClass } from "./okx-demo-backtest-job-durable-object.js";
import { createOkxDemoSnapshotLedgerRpcClass } from "./okx-demo-worker-durable-object.js";
import { createOkxDemoExecutionLedgerRpcClass } from "./okx-demo-execution-durable-object.js";
import { createOkxLiveReviewerLedgerRpcClass } from "./okx-live-reviewer-durable-object.js";
import { getCachedGoogleReviewerAuthenticator, DEFAULT_GOOGLE_REVIEWER_CLOCK } from "./google-reviewer-authenticator-cache.js";
import { createGoogleReviewerOAuthHandler } from "./google-reviewer-oauth-handler.js";
import { createGoogleReviewerSessionAuthenticator } from "./google-reviewer-session-authenticator.js";
import { createOkxLivePreviewHomeHandler } from "./okx-live-preview-home.js";
import { getOkxLiveReviewerLedgerStub } from "./okx-live-reviewer-ledger-binding.js";
import { createOkxLiveReadOnlyAccountHandler, createOkxLiveCredentialEnvironmentDiagnosticHandler } from "./okx-live-readonly-handler.js";
import { createOkxLiveExecutionAccountingHandler } from "./okx-live-execution-accounting-handler.js";
import { createOkxLiveExecutionPreviewStatusHandler } from "./okx-live-execution-preview-handler.js";
import { runOkxLiveAccountingCron } from "./okx-live-accounting-cron.js";
import { runOkxLiveExecutionMonitorCron } from "./okx-live-execution-monitor-cron.js";
import { createOkxLiveExecutionMonitorCronAuthHandler } from "./okx-live-execution-monitor-cron-auth.js";
import { createOkxLiveAccountingCronAuthHandler } from "./okx-live-accounting-cron-auth.js";
import { createOkxLiveAccountingAuthProbeHandler } from "./okx-live-accounting-auth-probe.js";
import { createOkxLiveMarketSignalScanHandler } from "./okx-live-market-signal-scan.js";
import { createOkxLiveMarketSignalCronAuthHandler } from "./okx-live-market-signal-cron-auth.js";
import { resolveLiveOAuthClientEnvNames } from "./okx-live-reviewer-oauth-config.js";

export const OkxDemoSnapshotLedger = createOkxDemoSnapshotLedgerRpcClass(DurableObject);
export const OkxDemoBacktestJobLedger = createOkxDemoBacktestJobLedgerRpcClass(DurableObject);
export const OkxDemoExecutionLedger = createOkxDemoExecutionLedgerRpcClass(DurableObject);
export const OkxLiveReviewerLedger = createOkxLiveReviewerLedgerRpcClass(DurableObject);

async function handleLiveOAuth(request, env) {
  try {
    const ledger = getOkxLiveReviewerLedgerStub(env);
    const subjects = typeof env?.GOOGLE_LIVE_REVIEWER_SUBJECTS === "string"
      ? env.GOOGLE_LIVE_REVIEWER_SUBJECTS.split(",").map(value => value.trim()).filter(Boolean)
      : [];
    // Prefer a dedicated Live OAuth client when a complete pair is provisioned.
    // Otherwise reuse the existing Preview Google client; Live still keeps its
    // own reviewer allowlist, Durable Object ledger, transaction and session cookies.
    const { clientIdEnvName, clientSecretEnvName } = resolveLiveOAuthClientEnvNames(env);
    const clientId = env?.[clientIdEnvName];
    const clientSecret = env?.[clientSecretEnvName];
    if (!subjects.length || new Set(subjects).size !== subjects.length ||
        typeof clientId !== "string" || !clientId.trim() ||
        typeof clientSecret !== "string" || !clientSecret.trim()) {
      return new Response(JSON.stringify({ error: "LIVE_OAUTH_UNAVAILABLE" }), {
        status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      });
    }
    const authenticateGoogle = getCachedGoogleReviewerAuthenticator({
      clientId, allowedSubjects: subjects,
      fetchImpl: globalThis.fetch, cryptoProvider: globalThis.crypto,
      clock: DEFAULT_GOOGLE_REVIEWER_CLOCK
    });
    const handler = createGoogleReviewerOAuthHandler({
      env, executionLedger: ledger, authenticateGoogle, fetchImpl: globalThis.fetch,
      cryptoProvider: globalThis.crypto, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK,
      routePrefix: "/auth/google/live", originEnvName: "OKX_LIVE_PREVIEW_ORIGIN",
      clientIdEnvName, clientSecretEnvName,
      logoutPath: "/auth/google/live/logout",
      diagnosticsEnabled: false,
      cookieNames: {
        transaction: "__Host-okx_live_oauth_tx",
        subDiagnostic: "__Host-okx_live_sub_diagnostic_tx",
        session: "__Host-okx_live_reviewer_session",
        csrf: "__Host-okx_live_reviewer_csrf"
      }
    });
    return await handler(request);
  } catch {
    return new Response(JSON.stringify({ error: "LIVE_OAUTH_UNAVAILABLE" }), {
      status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
}

async function authenticateLiveReviewer(request, env) {
  const ledger = getOkxLiveReviewerLedgerStub(env);
  const authenticateRequest = createGoogleReviewerSessionAuthenticator({
    executionLedger: ledger, cryptoProvider: globalThis.crypto, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK,
    cookieName: "__Host-okx_live_reviewer_session"
  });
  return authenticateRequest(request);
}

async function handleLivePreviewHome(request, env) {
  try {
    const handler = createOkxLivePreviewHomeHandler({
      authenticateRequest: request => authenticateLiveReviewer(request, env)
    });
    return await handler(request);
  } catch {
    // Fall back to the unauthenticated landing page without exposing internals.
    return null;
  }
}

async function handleLiveCredentialEnvironmentDiagnostic(request, env) {
  try {
    const handler = createOkxLiveCredentialEnvironmentDiagnosticHandler({
      env, authenticateRequest: request => authenticateLiveReviewer(request, env),
      fetchImpl: globalThis.fetch, cryptoProvider: globalThis.crypto, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK
    });
    return await handler(request);
  } catch {
    return new Response(JSON.stringify({ error: "LIVE_CREDENTIAL_DIAGNOSTIC_UNAVAILABLE" }), {
      status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
}

async function handleLiveReadOnly(request, env) {
  try {
    // Live reviewer sessions must use a separately provisioned Live namespace.
    // Deliberately do not fall back to either Demo ledger or Demo OAuth scope.
    const ledger = getOkxLiveReviewerLedgerStub(env);
    const authenticateRequest = createGoogleReviewerSessionAuthenticator({
      executionLedger: ledger, cryptoProvider: globalThis.crypto, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK, cookieName: "__Host-okx_live_reviewer_session"
    });
    const handler = createOkxLiveReadOnlyAccountHandler({
      env, authenticateRequest, fetchImpl: globalThis.fetch,
      cryptoProvider: globalThis.crypto, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK
    });
    return await handler(request);
  } catch {
    return new Response(JSON.stringify({ error: "LIVE_ACCOUNT_READ_UNAVAILABLE" }), {
      status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
}

async function handleLiveAccounting(request, env) {
  try {
    // Accounting sync is reviewer-only and CSRF-protected. It performs only
    // read-only OKX GETs and writes its results to the isolated Live ledger.
    const ledger = getOkxLiveReviewerLedgerStub(env);
    const authenticateRequest = createGoogleReviewerSessionAuthenticator({
      executionLedger: ledger, cryptoProvider: globalThis.crypto, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK, cookieName: "__Host-okx_live_reviewer_session"
    });
    const handler = createOkxLiveExecutionAccountingHandler({
      env, authenticateRequest, ledgerStubFactory: () => ledger,
      fetchImpl: globalThis.fetch, cryptoProvider: globalThis.crypto, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK,
      maxPagesPerStream: 2
    });
    return await handler(request);
  } catch {
    return new Response(JSON.stringify({ error: "LIVE_ACCOUNTING_ROUTE_UNAVAILABLE" }), {
      status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
}

async function handleLiveExecutionPreviewStatus(request, env) {
  try {
    const ledger = getOkxLiveReviewerLedgerStub(env);
    const authenticateRequest = createGoogleReviewerSessionAuthenticator({
      executionLedger: ledger, cryptoProvider: globalThis.crypto, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK,
      cookieName: "__Host-okx_live_reviewer_session"
    });
    const handler = createOkxLiveExecutionPreviewStatusHandler({
      authenticateRequest, ledgerStubFactory: () => ledger
    });
    return await handler(request);
  } catch {
    return new Response(JSON.stringify({ error: "LIVE_PREVIEW_STATUS_UNAVAILABLE" }), {
      status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
}

const handleInternalLiveAccountingCron = createOkxLiveAccountingCronAuthHandler({ runCron: runOkxLiveAccountingCron });
const handleInternalLiveAccountingAuthProbe = createOkxLiveAccountingAuthProbeHandler();
const handleInternalLiveMarketSignalCron = createOkxLiveMarketSignalCronAuthHandler();
const handleInternalLiveExecutionMonitorCron = createOkxLiveExecutionMonitorCronAuthHandler({
  runCron: env => runOkxLiveExecutionMonitorCron(env)
});

const wrappedWorker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/" && request.method === "GET") {
      const authenticatedHome = await handleLivePreviewHome(request, env);
      if (authenticatedHome) return authenticatedHome;
    }
    if (url.pathname.startsWith("/auth/google/live/")) {
      const response = await handleLiveOAuth(request, env);
      if (response) return response;
      return new Response(JSON.stringify({ error: "NOT_FOUND" }), {
        status: 404, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      });
    }
    if (url.pathname === "/api/internal/live/accounting/auth-probe") return handleInternalLiveAccountingAuthProbe(request, env);
    if (url.pathname === "/api/internal/live/market/signals/cron") return handleInternalLiveMarketSignalCron(request, env);
    if (url.pathname === "/api/internal/live/accounting/cron") return handleInternalLiveAccountingCron(request, env);
    if (url.pathname === "/api/internal/live/execution/reconcile/cron") return handleInternalLiveExecutionMonitorCron(request, env);
    if (url.pathname === "/api/live/diagnostics/key-environment") return handleLiveCredentialEnvironmentDiagnostic(request, env);
    if (url.pathname === "/api/live/market/signals") {
      const handler = createOkxLiveMarketSignalScanHandler({
        authenticateRequest: request => authenticateLiveReviewer(request, env),
        fetchImpl: globalThis.fetch, clock: DEFAULT_GOOGLE_REVIEWER_CLOCK
      });
      return handler(request);
    }
    if (url.pathname === "/api/live/account/health") return handleLiveReadOnly(request, env);
    if (url.pathname === "/api/live/execution/preview/status") return handleLiveExecutionPreviewStatus(request, env);
    if (url.pathname === "/api/live/execution/accounting/status" || url.pathname === "/api/live/execution/accounting/sync" || url.pathname === "/api/live/execution/kill-switch/activate") return handleLiveAccounting(request, env);
    if (url.pathname.startsWith("/api/live/")) {
      return new Response(JSON.stringify({ error: "LIVE_ROUTE_NOT_ENABLED" }), {
        status: 404, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      });
    }
    return worker.fetch(request, env, ctx);
  },
  async scheduled(event, env, ctx) {
    const jobs = [];
    if (env?.OKX_LIVE_ACCOUNTING_CRON_ENABLED === "true") {
      jobs.push(runOkxLiveAccountingCron(env).then(result => {
        if (result.status === "FAILED" || result.status === "INCOMPLETE") console.error("LIVE_ACCOUNTING_CRON_NOT_HEALTHY", { status: result.status, error: result.error, diagnosticCode: result.diagnosticCode, completedPnlStreams: result.completedPnlStreams });
        else console.log("LIVE_ACCOUNTING_CRON_OK", { status: result.status, completedPnlStreams: result.completedPnlStreams });
        return result;
      }).catch(error => { console.error("LIVE_ACCOUNTING_CRON_FAILED", { code: /^[A-Z0-9_]{1,64}$/.test(error?.message || "") ? error.message : "LIVE_ACCOUNTING_CRON_FAILED" }); throw error; }));
    }
    if (typeof worker.scheduled === "function") jobs.push(Promise.resolve(worker.scheduled(event, env, ctx)));
    if (jobs.length) await Promise.all(jobs);
  }
};
export default wrappedWorker;
