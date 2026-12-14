import { createOkxLiveReadOnlySigner } from "./okx-live-readonly-signer.js";
import { createOkxLiveReadOnlyClient } from "./okx-live-readonly-client.js";
import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { createOkxLiveExecutionRuntime } from "./okx-live-execution-runtime.js";
import { getOkxLiveReviewerLedgerStub } from "./okx-live-reviewer-ledger-binding.js";
import { loadOkxLivePreviewRiskPolicy } from "./okx-live-preview-risk-policy.js";
import { runOkxLiveExecutionMonitor } from "./okx-live-execution-monitor.js";

function fail(code) { throw new Error(code); }

/**
 * Isolated Preview-only Live reconciliation runner.
 * It uses a dedicated read-only OKX API key, a GET-only client and a runtime
 * with writeEnabled=false. This function does not register routes, Cron
 * triggers, or deploy configuration.
 */
export async function runOkxLiveExecutionMonitorCron(
  env,
  clock = () => Date.now(),
  ledgerOverride = null,
  dependencies = {}
) {
  if (env?.OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED !== "true") {
    return Object.freeze({ status: "DISABLED", mode: "live", readOnly: true, exchangeOrderWrites: false });
  }
  if (env?.OKX_LIVE_EXECUTION_SCOPE_ID !== "okx-live-execution-preview-v1") {
    fail("LIVE_EXECUTION_SCOPE_REQUIRED");
  }
  if (!ledgerOverride && !env?.OKX_LIVE_REVIEWER_LEDGER) fail("LIVE_REVIEWER_LEDGER_REQUIRED");
  const now = clock();
  if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_LIVE_EXECUTION_MONITOR_CLOCK");

  const policyResult = loadOkxLivePreviewRiskPolicy(env?.OKX_LIVE_RISK_POLICY_JSON);
  if (!policyResult.valid || policyResult.executable !== false || policyResult.enabled !== false) {
    fail("LIVE_PREVIEW_RISK_POLICY_INVALID");
  }

  const ledgerStub = ledgerOverride ?? (dependencies.ledgerStubFactory ?? getOkxLiveReviewerLedgerStub)(env);
  const signerFactory = dependencies.signerFactory ?? createOkxLiveReadOnlySigner;
  const clientFactory = dependencies.clientFactory ?? createOkxLiveReadOnlyClient;
  const publicClientFactory = dependencies.publicClientFactory ?? createOkxPublicSwapClient;
  const runtimeFactory = dependencies.runtimeFactory ?? createOkxLiveExecutionRuntime;
  const fetchImpl = dependencies.fetchImpl ?? globalThis.fetch;
  const cryptoProvider = dependencies.cryptoProvider ?? globalThis.crypto;
  if (typeof fetchImpl !== "function" || typeof signerFactory !== "function" ||
      typeof clientFactory !== "function" || typeof publicClientFactory !== "function" ||
      typeof runtimeFactory !== "function") fail("LIVE_EXECUTION_MONITOR_DEPENDENCIES_INVALID");

  // Never fall back to the general Live API key, which may carry trade scope.
  // The dedicated read-only key is provisioned separately in Preview.
  const credentials = {
    apiKey: env?.OKX_LIVE_READONLY_API_KEY,
    secretKey: env?.OKX_LIVE_READONLY_SECRET_KEY,
    passphrase: env?.OKX_LIVE_READONLY_PASSPHRASE
  };
  if (Object.values(credentials).some(value => typeof value !== "string" || !value.trim())) {
    fail("LIVE_READ_ONLY_CREDENTIALS_MISSING");
  }

  const signer = signerFactory({
    mode: "live", readOnly: true, ...credentials, cryptoProvider, clock
  });
  if (signer?.mode !== "live" || signer?.readOnly !== true || typeof signer.signGet !== "function") {
    fail("LIVE_READ_ONLY_SIGNER_REQUIRED");
  }
  const accountClient = clientFactory({
    mode: "live", readOnly: true, signer, fetchImpl, timeoutMs: 5000
  });
  if (accountClient?.mode !== "live" || accountClient?.readOnly !== true) {
    fail("LIVE_READ_ONLY_ACCOUNT_CLIENT_REQUIRED");
  }
  const publicClient = publicClientFactory({ fetchImpl, timeoutMs: 5000 });
  const runtime = runtimeFactory({
    mode: "live",
    accountScopeId: env.OKX_LIVE_EXECUTION_SCOPE_ID,
    reviewerLedgerStub: ledgerStub,
    internalRpcCapability: env?.OKX_LIVE_INTERNAL_RPC_SECRET,
    accountClient,
    publicClient,
    policy: policyResult.policy,
    writeEnabled: false,
    fetchImpl,
    cryptoProvider,
    clock
  });
  const monitorRuntime = runtime?.monitor;
  if (runtime?.mode !== "live" || runtime?.writeEnabled !== false ||
      monitorRuntime?.mode !== "live" || monitorRuntime?.writeEnabled !== false ||
      monitorRuntime?.reconciler?.mode !== "live" || monitorRuntime?.reconciler?.readOnly !== true ||
      !monitorRuntime?.ledger || typeof monitorRuntime.ledger.listReconciliationCandidates !== "function") {
    fail("LIVE_READ_ONLY_RUNTIME_REQUIRED");
  }

  return runOkxLiveExecutionMonitor({
    mode: "live", runtime: monitorRuntime, clock, batchSize: 5, submissionTimeoutMs: 15000
  });
}
