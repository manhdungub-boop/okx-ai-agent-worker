import { createOkxLiveExecutionLedgerAdapter } from "./okx-live-execution-ledger-adapter.js";
import { createOkxLiveExecutionMonitorLedgerAdapter } from "./okx-live-execution-monitor-ledger-adapter.js";
import { syncOkxLiveEquitySnapshot } from "./okx-live-equity-snapshot.js";
import { syncOkxLivePnlHistory, syncOkxLivePnlHistoryIncremental } from "./okx-live-history-importer.js";
import { createOkxLiveRiskStateProvider } from "./okx-live-risk-state-provider.js";
import { createStrategyRiskMetricsProvider } from "./strategy-risk-metrics-provider.js";
import { createOkxLiveOrderReconciler } from "./okx-live-order-reconciler.js";
import { createOkxLiveExecutionCoordinator } from "./okx-live-execution-coordinator.js";
import { createOkxLiveExecutionClient } from "./okx-live-execution-client.js";
import { createOkxLiveRiskWindowProvider } from "./okx-live-risk-window-provider.js";

function fail(code) { throw new Error(code); }

/**
 * Assembles the isolated Live runtime. It has no HTTP routes and defaults to
 * read-only operation. Risk windows default to the Vietnam local calendar.
 * Live submission is impossible unless the caller explicitly passes
 * writeEnabled=true, an approved policy, a Live signer and its authority.
 */
export function createOkxLiveExecutionRuntime({
  mode, accountScopeId, reviewerLedgerStub, internalRpcCapability, accountClient, publicClient,
  policy, getRiskWindow, timezone = "Asia/Ho_Chi_Minh",
  writeEnabled = false, signer, signerAuthority,
  fetchImpl = globalThis.fetch, cryptoProvider = globalThis.crypto,
  clock = () => Date.now(), approvalTtlMs = 60000,
  maxSnapshotAgeMs = 5000, maxAccountSnapshotAgeMs = 5000,
  maxMarketDataAgeMs = 30000, maxLeverage = 2,
  historyMaxPagesPerStream = 2
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (typeof accountScopeId !== "string" || !/^okx-live-execution-[a-z0-9-]{1,96}$/.test(accountScopeId)) fail("INVALID_LIVE_EXECUTION_SCOPE");
  if (!policy || typeof policy !== "object") fail("LIVE_OPERATOR_RISK_POLICY_REQUIRED");
  if (typeof policy.capitalUsdt !== "number" || !Number.isFinite(policy.capitalUsdt) || policy.capitalUsdt <= 0) {
    fail("LIVE_OPERATOR_RISK_POLICY_CAPITAL_REQUIRED");
  }
  if (!accountClient || !publicClient || typeof clock !== "function" || typeof writeEnabled !== "boolean" || !Number.isSafeInteger(historyMaxPagesPerStream) || historyMaxPagesPerStream < 1 || historyMaxPagesPerStream > 10) fail("INVALID_LIVE_RUNTIME_DEPENDENCIES");
  if (writeEnabled === true && (!signer || signer.mode !== "live" || signer.writeEnabled !== true || !signerAuthority || typeof signerAuthority !== "object")) {
    fail("LIVE_SIGNER_AND_AUTHORITY_REQUIRED");
  }

  const trustedRiskWindow = typeof getRiskWindow === "function"
    ? getRiskWindow
    : createOkxLiveRiskWindowProvider({ timezone, clock, maxSnapshotAgeMs });
  const ledger = createOkxLiveExecutionLedgerAdapter(reviewerLedgerStub, { internalRpcCapability });
  const getRiskMetrics = createStrategyRiskMetricsProvider({
    ledger,
    getRiskWindow: trustedRiskWindow,
    initialEquityUsdt: policy.capitalUsdt,
    clock
  });
  const syncRiskStateEquitySnapshot = accountSnapshot => syncOkxLiveEquitySnapshot({
    mode: "live",
    accountClient: { getAccountPositionRisk: async () => accountSnapshot },
    ledger, clock, maxExchangeSnapshotAgeMs: maxAccountSnapshotAgeMs
  });
  const getRiskState = createOkxLiveRiskStateProvider({
    mode: "live", accountClient, publicClient,
    getStrategyRiskMetrics: getRiskMetrics,
    syncEquitySnapshot: syncRiskStateEquitySnapshot,
    clock, maxAccountSnapshotAgeMs, maxMarketDataAgeMs, maxLeverage
  });
  const reconciler = createOkxLiveOrderReconciler({
    mode: "live", accountClient, ledger, getRiskState, clock
  });
  const monitorLedger = createOkxLiveExecutionMonitorLedgerAdapter(reviewerLedgerStub, { internalRpcCapability });
  const monitorReconciler = createOkxLiveOrderReconciler({
    mode: "live", accountClient, ledger: monitorLedger, getRiskState, clock
  });
  const monitor = Object.freeze({
    mode: "live", writeEnabled: false, ledger: monitorLedger, reconciler: monitorReconciler
  });
  const executionClient = writeEnabled === true ? createOkxLiveExecutionClient({
    mode: "live", writeEnabled: true, signer, signerAuthority, ledger,
    getReconciledState: getRiskState,
    getLeverageInfo: accountClient.getLeverageInfo.bind(accountClient),
    getMarketSnapshot: publicClient.getMarketSnapshot.bind(publicClient),
    policy, maxSnapshotAgeMs, fetchImpl, clock
  }) : undefined;
  const approvalGate = Object.freeze({
    approve: input => ledger.approveIntent(input),
    reject: input => ledger.rejectIntent(input)
  });
  const coordinator = createOkxLiveExecutionCoordinator({
    mode: "live", accountScopeId, getRiskState, publicClient,
    getLeverageInfo: accountClient.getLeverageInfo.bind(accountClient),
    ledger, approvalGate, executionClient, reconciler, policy,
    writeEnabled, cryptoProvider, clock, approvalTtlMs, maxSnapshotAgeMs
  });

  async function syncEquitySnapshot() {
    return syncOkxLiveEquitySnapshot({ mode: "live", accountClient, ledger, clock });
  }
  async function syncPnlHistory(options = {}) {
    return syncOkxLivePnlHistory({ ...options, mode: "live", accountClient, ledger, clock, maxPagesPerStream: historyMaxPagesPerStream });
  }
  async function syncPnlHistoryIncremental(options = {}) {
    return syncOkxLivePnlHistoryIncremental({ ...options, mode: "live", accountClient, ledger, clock, maxPagesPerStream: historyMaxPagesPerStream });
  }
  async function getStatus() {
    const freeze = await ledger.getFreeze();
    const baseline = await ledger.getInitialEquityBaseline();
    const streams = await ledger.getStrategyImportStreams();
    return Object.freeze({
      mode: "live", readOnly: writeEnabled !== true, writeEnabled,
      accountScopeId, frozen: freeze?.frozen !== false,
      equityBaselinePresent: Boolean(baseline),
      pnlImportStreams: Array.isArray(streams) ? streams : [],
      orderRoutesEnabled: false
    });
  }
  return Object.freeze({
    mode: "live", writeEnabled, getRiskWindow: trustedRiskWindow,
    ledger, getRiskMetrics, getRiskState, reconciler, monitor,
    syncEquitySnapshot, syncPnlHistory, syncPnlHistoryIncremental,
    getStatus,
    propose: coordinator.propose,
    approve: coordinator.approve,
    reject: coordinator.reject,
    submitApproved: coordinator.submitApproved,
    reconcile: coordinator.reconcile
  });
}
