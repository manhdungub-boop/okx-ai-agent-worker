import { syncOkxDemoEquitySnapshot } from "./okx-demo-equity-snapshot.js";
import { syncOkxDemoCashBalanceSnapshot } from "./okx-demo-cash-balance-snapshot.js";

/**
 * Explicit, invocation-driven capture of independent read-only Demo snapshots.
 * No timer, background loop, exchange writes, or order execution is created.
 */
export async function syncOkxDemoReadOnlySnapshots({
  mode, accountClient, ledger, equityLedger=ledger, cashBalanceLedger=ledger, clock = () => Date.now(),
} = {}) {
  if (mode !== "demo") throw new Error("DEMO_MODE_REQUIRED");
  if(!equityLedger||!cashBalanceLedger)throw new Error("SNAPSHOT_LEDGER_REQUIRED");
  const [equity, cashBalance] = await Promise.allSettled([
    syncOkxDemoEquitySnapshot({ mode, accountClient, ledger:equityLedger, clock }),
    syncOkxDemoCashBalanceSnapshot({ mode, accountClient, ledger:cashBalanceLedger, clock })
  ]);
  const summarize = result => result.status === "fulfilled"
    ? Object.freeze({ status: result.value?.duplicate ? "DUPLICATE" : "CAPTURED", result: result.value })
    : Object.freeze({ status: "ATTENTION_REQUIRED", errorCode: String(result.reason?.message ?? "SNAPSHOT_CAPTURE_FAILED").slice(0, 96) });
  return Object.freeze({
    mode: "demo", readOnly: true, mutatesLedger: true,
    orderExecution: false, riskEngineEligible: false,
    equity: summarize(equity), cashBalance: summarize(cashBalance),
    capturedAt: clock()
  });
}
