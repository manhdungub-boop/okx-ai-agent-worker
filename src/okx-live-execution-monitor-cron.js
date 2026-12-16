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
    // The same authenticated server-to-server token gates ledger reconciliation RPC writes.
    internalRpcSecret: env?.OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN,
    accountClient,
    publicClient,
    policy: policyResult.policy,
    writeEnabled: false,
    fetchImpl,
    cryptoProvider,
    clock
  });
  if (runtime?.mode !== "live" || runtime?.writeEnabled !== false ||
      runtime?.reconciler?.mode !== "live" || runtime?.reconciler?.readOnly !== true) {
    fail("LIVE_READ_ONLY_RUNTIME_REQUIRED");
  }

  return runOkxLiveExecutionMonitor({
    mode: "live", runtime, clock, batchSize: 5, submissionTimeoutMs: 15000,
    beforeReconciliation: async () => {
      // Refresh equity and PnL in the same Durable Object namespace that owns
      // the due intents. An incomplete import must block reconciliation.
      if (typeof runtime.syncEquitySnapshot !== "function" ||
          typeof runtime.syncPnlHistory !== "function" ||
          typeof runtime.syncPnlHistoryIncremental !== "function" ||
          typeof runtime.ledger?.getStrategyImportStreams !== "function") {
        fail("LIVE_ACCOUNTING_SYNC_REQUIRED");
      }
      await runtime.syncEquitySnapshot();
      const existingStreams = await runtime.ledger.getStrategyImportStreams();
      if (!Array.isArray(existingStreams)) fail("LIVE_STRATEGY_IMPORT_STREAMS_INVALID");
      const requiredStreams = [
        "okx_live_fills:BTC-USDT-SWAP",
        "okx_live_fills:ETH-USDT-SWAP",
        "okx_live_funding:BTC-USDT-SWAP",
        "okx_live_funding:ETH-USDT-SWAP"
      ];
      const initialHistoryComplete = requiredStreams.every(streamKey =>
        existingStreams.some(item => item?.streamKey === streamKey && item.complete === true)
      );
      let pnlResult;
      if (initialHistoryComplete) {
        pnlResult = await runtime.syncPnlHistoryIncremental();
      } else {
        // A completed initial import establishes the high-water marks, but
        // does not create the incremental-refresh records required by risk
        // metrics. Run one bounded incremental pass before reconciliation.
        const initialResult = await runtime.syncPnlHistory();
        const initialComplete = Boolean(initialResult && initialResult.mode === "live" &&
          initialResult.readOnly === true && initialResult.orderExecution === false &&
          initialResult.complete === true);
        if (!initialComplete) return false;
        pnlResult = await runtime.syncPnlHistoryIncremental();
      }
      return Boolean(pnlResult && pnlResult.mode === "live" && pnlResult.readOnly === true &&
        pnlResult.orderExecution === false && pnlResult.complete === true);
    }
  });
}
