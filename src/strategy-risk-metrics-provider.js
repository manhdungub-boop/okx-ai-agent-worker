/**
 * Adapts the durable strategy ledger to the risk-state provider contract.
 * Calendar boundaries and starting equity must come from trusted host policy.
 */
export function createStrategyRiskMetricsProvider({ledger,getRiskWindow,initialEquityUsdt,clock=()=>Date.now()}={}) {
  if (!ledger || typeof ledger.getRiskMetrics !== "function") throw new Error("STRATEGY_LEDGER_REQUIRED");
  if (typeof getRiskWindow !== "function") throw new Error("TRUSTED_RISK_WINDOW_PROVIDER_REQUIRED");
  if (typeof clock !== "function") throw new Error("STRATEGY_RISK_CLOCK_REQUIRED");
  if (initialEquityUsdt !== undefined &&
      (typeof initialEquityUsdt !== "number" || !Number.isFinite(initialEquityUsdt) || initialEquityUsdt <= 0)) {
    throw new Error("STRATEGY_RISK_POLICY_CAPITAL_INVALID");
  }

  return async function getStrategyRiskMetrics() {
    const window = await getRiskWindow();
    if (!window || typeof window !== "object") throw new Error("RISK_WINDOW_INVALID");

    const expectedInitialEquityUsdt = initialEquityUsdt ?? window.initialEquityUsdt;
    const metrics = await ledger.getRiskMetrics({
      ...window,
      ...(expectedInitialEquityUsdt === undefined ? {} : { initialEquityUsdt: expectedInitialEquityUsdt })
    });

    if (!metrics || typeof metrics !== "object" || metrics.readOnly !== true ||
        !["SQLITE_STRATEGY_LEDGER", "OKX_DEMO_DURABLE_STRATEGY_LEDGER", "OKX_LIVE_DURABLE_STRATEGY_LEDGER"].includes(metrics.source) ||
        typeof metrics.currentEquityUsdt !== "number" || !Number.isFinite(metrics.currentEquityUsdt) || metrics.currentEquityUsdt <= 0 ||
        !Number.isSafeInteger(metrics.equitySnapshotAt) || metrics.equitySnapshotAt <= 0) {
      throw new Error("STRATEGY_RISK_METRICS_INVALID");
    }
    if (metrics.source === "OKX_LIVE_DURABLE_STRATEGY_LEDGER" && expectedInitialEquityUsdt === undefined) {
      throw new Error("STRATEGY_RISK_POLICY_CAPITAL_REQUIRED");
    }
    // SQLite's local test ledger consumes the trusted initial equity to compute
    // drawdown but intentionally does not return it. Durable Live ledgers return
    // their persisted baseline, which must match the operator-approved capital.
    if (expectedInitialEquityUsdt !== undefined && metrics.source !== "SQLITE_STRATEGY_LEDGER" &&
        (typeof metrics.initialEquityUsdt !== "number" ||
         !Number.isFinite(metrics.initialEquityUsdt) ||
         Math.abs(metrics.initialEquityUsdt - expectedInitialEquityUsdt) > 1e-6)) {
      throw new Error("STRATEGY_RISK_POLICY_MISMATCH");
    }

    // Keep the same 30-second default used by SQLite and Durable Object ledgers
    // when a trusted custom window omits the optional freshness override.
    const maxSnapshotAgeMs = window.maxSnapshotAgeMs === undefined ? 30000 : window.maxSnapshotAgeMs;
    if (!Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 0) {
      throw new Error("RISK_WINDOW_INVALID");
    }
    const snapshotCheckedAt = clock();
    const snapshotAgeMs = snapshotCheckedAt - metrics.equitySnapshotAt;
    if (!Number.isSafeInteger(snapshotCheckedAt) || snapshotCheckedAt <= 0 ||
        snapshotAgeMs < 0 || snapshotAgeMs > maxSnapshotAgeMs) {
      throw new Error("EQUITY_SNAPSHOT_STALE");
    }

    for (const key of ["dailyRealizedLossUsdt", "weeklyRealizedLossUsdt", "strategyDrawdownUsdt"]) {
      if (typeof metrics[key] !== "number" || !Number.isFinite(metrics[key]) || metrics[key] < 0) {
        throw new Error("STRATEGY_RISK_METRICS_INVALID");
      }
    }
    return Object.freeze({
      dailyRealizedLossUsdt: metrics.dailyRealizedLossUsdt,
      weeklyRealizedLossUsdt: metrics.weeklyRealizedLossUsdt,
      strategyDrawdownUsdt: metrics.strategyDrawdownUsdt,
      currentEquityUsdt: metrics.currentEquityUsdt,
      equitySnapshotAt: metrics.equitySnapshotAt,
      source: metrics.source,
      readOnly: metrics.readOnly
    });
  };
}
