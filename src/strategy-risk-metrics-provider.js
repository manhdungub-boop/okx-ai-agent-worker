/**
 * Adapts the durable strategy ledger to the Demo risk-state provider contract.
 * Timezone/calendar boundaries and starting equity must be supplied by trusted host policy.
 */
export function createStrategyRiskMetricsProvider({ledger,getRiskWindow}={}){
 if(!ledger||typeof ledger.getRiskMetrics!=="function")throw new Error("STRATEGY_LEDGER_REQUIRED");
 if(typeof getRiskWindow!=="function")throw new Error("TRUSTED_RISK_WINDOW_PROVIDER_REQUIRED");
 return async function getStrategyRiskMetrics(){
  const window=await getRiskWindow();
  if(!window||typeof window!=="object")throw new Error("RISK_WINDOW_INVALID");
  const metrics=await ledger.getRiskMetrics(window);
  if(!metrics||typeof metrics!=="object"||metrics.readOnly!==true||
      !["SQLITE_STRATEGY_LEDGER","OKX_DEMO_DURABLE_STRATEGY_LEDGER","OKX_LIVE_DURABLE_STRATEGY_LEDGER"].includes(metrics.source)||
      typeof metrics.currentEquityUsdt!=="number"||!Number.isFinite(metrics.currentEquityUsdt)||metrics.currentEquityUsdt<=0||
      !Number.isSafeInteger(metrics.equitySnapshotAt)||metrics.equitySnapshotAt<=0) {
   throw new Error("STRATEGY_RISK_METRICS_INVALID");
  }
  for(const key of ["dailyRealizedLossUsdt","weeklyRealizedLossUsdt","strategyDrawdownUsdt"]){
   if(typeof metrics[key]!=="number"||!Number.isFinite(metrics[key])||metrics[key]<0)throw new Error("STRATEGY_RISK_METRICS_INVALID");
  }
  return Object.freeze({
   dailyRealizedLossUsdt:metrics.dailyRealizedLossUsdt,
   weeklyRealizedLossUsdt:metrics.weeklyRealizedLossUsdt,
   strategyDrawdownUsdt:metrics.strategyDrawdownUsdt,
   currentEquityUsdt:metrics.currentEquityUsdt,
   equitySnapshotAt:metrics.equitySnapshotAt,
   source:metrics.source,
   readOnly:metrics.readOnly
  });
 };
}
