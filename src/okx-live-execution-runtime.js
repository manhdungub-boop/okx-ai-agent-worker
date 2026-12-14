import { createOkxLiveExecutionLedgerAdapter } from "./okx-live-execution-ledger-adapter.js";
import { syncOkxLiveEquitySnapshot } from "./okx-live-equity-snapshot.js";
import { syncOkxLivePnlHistory, syncOkxLivePnlHistoryIncremental } from "./okx-live-history-importer.js";
import { createOkxLiveRiskStateProvider } from "./okx-live-risk-state-provider.js";
import { createStrategyRiskMetricsProvider } from "./strategy-risk-metrics-provider.js";
import { createOkxLiveOrderReconciler } from "./okx-live-order-reconciler.js";
import { createOkxLiveExecutionCoordinator } from "./okx-live-execution-coordinator.js";
import { createOkxLiveExecutionClient } from "./okx-live-execution-client.js";
import { createOkxLiveRiskWindowProvider } from "./okx-live-risk-window-provider.js";
import {
  loadOkxLiveExecutionApprovalPolicy,
  areOkxLiveOrderWriteFlagsEnabled
} from "./okx-live-execution-approval-policy.js";

function fail(code) { throw new Error(code); }
function stablePolicyValue(value) {
  if (Array.isArray(value)) return `[${value.map(stablePolicyValue).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stablePolicyValue(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Assembles the isolated Live runtime. It has no HTTP routes and defaults to
 * read-only operation. Enabling writes requires two independent environment
 * switches, a fresh allowlisted approval document, the exact approved risk
 * policy, the dedicated Live scope, and a separately provisioned signer.
 */
export function createOkxLiveExecutionRuntime({
  mode, accountScopeId, reviewerLedgerStub, accountClient, publicClient,
  policy, getRiskWindow, timezone = "Asia/Ho_Chi_Minh",
  writeEnabled = false, env, liveApprovalDocument, approverSubjects = [],
  signer, signerAuthority,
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

  let approvedPolicy = policy;
  if (writeEnabled === true) {
    if (!areOkxLiveOrderWriteFlagsEnabled(env)) fail("LIVE_ORDER_WRITE_FLAGS_DISABLED");
    if (accountScopeId !== "okx-live-execution-live-v1") fail("LIVE_EXECUTION_SCOPE_MISMATCH");
    const approval = loadOkxLiveExecutionApprovalPolicy(liveApprovalDocument, {
      approverSubjects, now: clock()
    });
    if (approval.valid !== true || approval.executable !== true || approval.enabled !== true) {
      fail(approval.code || "LIVE_APPROVAL_POLICY_REQUIRED");
    }
    if (stablePolicyValue(policy) !== stablePolicyValue(approval.policy)) fail("LIVE_APPROVED_POLICY_MISMATCH");
    // A caller-supplied calendar/window could reset daily or weekly loss caps.
    if (timezone !== "Asia/Ho_Chi_Minh" || typeof getRiskWindow === "function") {
      fail("LIVE_APPROVED_RISK_WINDOW_REQUIRED");
    }
    // Validate against the original approved ceilings before applying tighter caps.
    if (!Number.isSafeInteger(maxLeverage) || maxLeverage < 1 || maxLeverage > approval.policy.maxLeverage ||
        !Number.isSafeInteger(maxMarketDataAgeMs) || maxMarketDataAgeMs < 1 || maxMarketDataAgeMs > approval.policy.maxMarketDataAgeMs ||
        !Number.isSafeInteger(maxAccountSnapshotAgeMs) || maxAccountSnapshotAgeMs < 1 || maxAccountSnapshotAgeMs > 5000 ||
        !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 1 || maxSnapshotAgeMs > 5000 ||
        !Number.isSafeInteger(approvalTtlMs) || approvalTtlMs < 1000 || approvalTtlMs > 60000) {
      fail("LIVE_RUNTIME_RISK_LIMIT_OVERRIDE");
    }
    // Apply only validated tighter runtime caps to every downstream risk check.
    const effectivePolicy = Object.freeze({
      ...approval.policy,
      maxLeverage,
      maxMarketDataAgeMs
    });
    policy = effectivePolicy;
    approvedPolicy = effectivePolicy;
  }

  if (writeEnabled === true && (!signer || signer.mode !== "live" || signer.writeEnabled !== true || !signerAuthority || typeof signerAuthority !== "object")) {
    fail("LIVE_SIGNER_AND_AUTHORITY_REQUIRED");
  }

  const trustedRiskWindow = writeEnabled === true
    ? createOkxLiveRiskWindowProvider({ timezone: "Asia/Ho_Chi_Minh", clock, maxSnapshotAgeMs })
    : typeof getRiskWindow === "function"
      ? getRiskWindow
      : createOkxLiveRiskWindowProvider({ timezone, clock, maxSnapshotAgeMs });
  const ledger = createOkxLiveExecutionLedgerAdapter(reviewerLedgerStub);
  const getRiskMetrics = createStrategyRiskMetricsProvider({
    ledger,
    getRiskWindow: trustedRiskWindow,
    initialEquityUsdt: approvedPolicy.capitalUsdt,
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
    mode: "live", accountClient, ledger, getRiskState, clock,
    maxSnapshotAgeMs: writeEnabled === true ? maxSnapshotAgeMs : undefined
  });
  const executionClient = writeEnabled === true ? createOkxLiveExecutionClient({
    mode: "live", writeEnabled: true, signer, signerAuthority, ledger,
    getReconciledState: getRiskState,
    getLeverageInfo: accountClient.getLeverageInfo.bind(accountClient),
    getMarketSnapshot: publicClient.getMarketSnapshot.bind(publicClient),
    policy: approvedPolicy, maxSnapshotAgeMs, fetchImpl, clock
  }) : undefined;
  const approvalGate = Object.freeze({
    approve: input => ledger.approveIntent(input),
    reject: input => ledger.rejectIntent(input)
  });
  const coordinator = createOkxLiveExecutionCoordinator({
    mode: "live", accountScopeId, getRiskState, publicClient,
    getLeverageInfo: accountClient.getLeverageInfo.bind(accountClient),
    ledger, approvalGate, executionClient, reconciler, policy: approvedPolicy,
    writeEnabled, cryptoProvider, clock, approvalTtlMs, maxSnapshotAgeMs
  });

  async function syncEquitySnapshot() {
    return syncOkxLiveEquitySnapshot({
      mode: "live", accountClient, ledger, clock,
      maxExchangeSnapshotAgeMs: writeEnabled === true ? maxAccountSnapshotAgeMs : undefined
    });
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
    mode: "live", writeEnabled, approvedPolicy, getRiskWindow: trustedRiskWindow,
    ledger, getRiskMetrics, getRiskState, reconciler,
    syncEquitySnapshot, syncPnlHistory, syncPnlHistoryIncremental,
    getStatus,
    propose: coordinator.propose,
    approve: coordinator.approve,
    reject: coordinator.reject,
    submitApproved: coordinator.submitApproved,
    reconcile: coordinator.reconcile
  });
}
