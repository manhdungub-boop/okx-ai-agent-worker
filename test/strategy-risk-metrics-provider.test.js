import test from "node:test";
import assert from "node:assert/strict";
import {createStrategyRiskMetricsProvider} from "../src/strategy-risk-metrics-provider.js";

const metrics={dailyRealizedLossUsdt:0.25,weeklyRealizedLossUsdt:0.75,strategyDrawdownUsdt:1.2,currentEquityUsdt:48.8,equitySnapshotAt:1000,source:"SQLITE_STRATEGY_LEDGER",readOnly:true};

test("passes trusted calendar boundaries and policy capital to SQLite ledger without requiring an omitted return field",async()=>{
 const window={now:2000,dayStart:100,weekStart:0,maxSnapshotAgeMs:30000};
 let received;
 const provider=createStrategyRiskMetricsProvider({ledger:{getRiskMetrics:value=>{received=value;return metrics;}},getRiskWindow:async()=>window,initialEquityUsdt:50,clock:()=>2000});
 const result=await provider();
 assert.deepEqual(received,{...window,initialEquityUsdt:50});
 assert.equal(result.dailyRealizedLossUsdt,0.25);
 assert.equal(result.weeklyRealizedLossUsdt,0.75);
 assert.equal(result.strategyDrawdownUsdt,1.2);
 assert.equal(result.source,"SQLITE_STRATEGY_LEDGER");
});

test("uses a trusted initial-equity value from the risk window when supplied",async()=>{
 const window={now:2000,dayStart:100,weekStart:0,initialEquityUsdt:50,maxSnapshotAgeMs:30000};
 let received;
 const provider=createStrategyRiskMetricsProvider({ledger:{getRiskMetrics:value=>{received=value;return metrics;}},getRiskWindow:()=>window,clock:()=>2000});
 await provider();
 assert.deepEqual(received,window);
});

test("rejects a durable ledger baseline that differs from the approved policy capital",async()=>{
 const live={...metrics,source:"OKX_LIVE_DURABLE_STRATEGY_LEDGER",initialEquityUsdt:49.99};
 const provider=createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:()=>live},
  getRiskWindow:()=>({now:2000,maxSnapshotAgeMs:30000}),
  initialEquityUsdt:50,clock:()=>2000
 });
 await assert.rejects(()=>provider(),/STRATEGY_RISK_POLICY_MISMATCH/);
});

test("accepts OKX baseline fractional precision within one micro USDT",async()=>{
 const live={...metrics,source:"OKX_LIVE_DURABLE_STRATEGY_LEDGER",initialEquityUsdt:100.00000089666489};
 const provider=createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:async()=>live},
  getRiskWindow:async()=>({now:2000,maxSnapshotAgeMs:30000}),
  initialEquityUsdt:100,clock:()=>2000
 });
 const result=await provider();
 assert.equal(result.source,"OKX_LIVE_DURABLE_STRATEGY_LEDGER");
});

test("rejects a Live baseline more than one micro USDT away from approved capital",async()=>{
 const live={...metrics,source:"OKX_LIVE_DURABLE_STRATEGY_LEDGER",initialEquityUsdt:100.000002};
 const provider=createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:async()=>live},
  getRiskWindow:async()=>({now:2000,maxSnapshotAgeMs:30000}),
  initialEquityUsdt:100,clock:()=>2000
 });
 await assert.rejects(()=>provider(),/STRATEGY_RISK_POLICY_MISMATCH/);
});

test("requires trusted capital for Live ledger metrics",async()=>{
 const live={...metrics,source:"OKX_LIVE_DURABLE_STRATEGY_LEDGER"};
 const provider=createStrategyRiskMetricsProvider({ledger:{getRiskMetrics:async()=>live},getRiskWindow:()=>({now:2000,maxSnapshotAgeMs:30000})});
 await assert.rejects(()=>provider(),/STRATEGY_RISK_POLICY_CAPITAL_REQUIRED/);
});

test("awaits asynchronous Durable Object RPC risk metrics and rejects untrusted results",async()=>{
 const durableMetrics={...metrics,source:"OKX_DEMO_DURABLE_STRATEGY_LEDGER"};
 const provider=createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:async()=>durableMetrics},
  getRiskWindow:async()=>({now:2000,maxSnapshotAgeMs:30000}),clock:()=>2000
 });
 const result=await provider();
 assert.equal(result.source,"OKX_DEMO_DURABLE_STRATEGY_LEDGER");
 await assert.rejects(()=>createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:async()=>({...durableMetrics,readOnly:false})},
  getRiskWindow:async()=>({now:2000,maxSnapshotAgeMs:30000})
 })(),/STRATEGY_RISK_METRICS_INVALID/);
});

test("requires a ledger and explicit trusted risk-window provider",()=>{
 assert.throws(()=>createStrategyRiskMetricsProvider({getRiskWindow:()=>({})}),/STRATEGY_LEDGER_REQUIRED/);
 assert.throws(()=>createStrategyRiskMetricsProvider({ledger:{getRiskMetrics:()=>metrics}}),/TRUSTED_RISK_WINDOW_PROVIDER_REQUIRED/);
});

test("fails closed on missing or invalid ledger metrics",async()=>{
 const provider=createStrategyRiskMetricsProvider({ledger:{getRiskMetrics:()=>({dailyRealizedLossUsdt:0})},getRiskWindow:()=>({})});
 await assert.rejects(()=>provider(),/STRATEGY_RISK_METRICS_INVALID/);
});

test("preserves the ledger 30-second freshness default when a custom window omits it",async()=>{
 const provider=createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:async()=>metrics},
  getRiskWindow:async()=>({now:2000,dayStart:100,weekStart:0}),
  clock:()=>2000
 });
 const result=await provider();
 assert.equal(result.equitySnapshotAt,1000);
});

test("rejects an equity snapshot that becomes stale while the ledger RPC is in flight",async()=>{
 let now=2000;
 const provider=createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:async()=>{now=6001;return metrics;}},
  getRiskWindow:async()=>({now:2000,maxSnapshotAgeMs:5000}),
  clock:()=>now
 });
 await assert.rejects(()=>provider(),/EQUITY_SNAPSHOT_STALE/);
});

test("accepts the separately namespaced Live durable strategy ledger source when capital matches",async()=>{
 const live={...metrics,source:"OKX_LIVE_DURABLE_STRATEGY_LEDGER",initialEquityUsdt:50};
 const provider=createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:async()=>live},
  getRiskWindow:async()=>({now:2000,maxSnapshotAgeMs:30000}),
  initialEquityUsdt:50,clock:()=>2000
 });
 const result=await provider();
 assert.equal(result.source,"OKX_LIVE_DURABLE_STRATEGY_LEDGER");
});
