import test from "node:test";
import assert from "node:assert/strict";
import {createStrategyRiskMetricsProvider} from "../src/strategy-risk-metrics-provider.js";

const metrics={dailyRealizedLossUsdt:0.25,weeklyRealizedLossUsdt:0.75,strategyDrawdownUsdt:1.2,currentEquityUsdt:48.8,equitySnapshotAt:1000,source:"SQLITE_STRATEGY_LEDGER",readOnly:true};
test("uses explicit trusted calendar boundaries and returns only validated risk metrics",async()=>{
 const window={now:2000,dayStart:100,weekStart:0,initialEquityUsdt:50,maxSnapshotAgeMs:30000};
 let received;
 const provider=createStrategyRiskMetricsProvider({ledger:{getRiskMetrics:value=>{received=value;return metrics;}},getRiskWindow:async()=>window});
 const result=await provider();
 assert.deepEqual(received,window);
 assert.equal(result.dailyRealizedLossUsdt,0.25);
 assert.equal(result.weeklyRealizedLossUsdt,0.75);
 assert.equal(result.strategyDrawdownUsdt,1.2);
 assert.equal(result.source,"SQLITE_STRATEGY_LEDGER");
});

test("awaits asynchronous Durable Object RPC risk metrics and rejects untrusted results",async()=>{
 const durableMetrics={...metrics,source:"OKX_DEMO_DURABLE_STRATEGY_LEDGER"};
 const provider=createStrategyRiskMetricsProvider({
  ledger:{getRiskMetrics:async()=>durableMetrics},
  getRiskWindow:async()=>({now:2000,maxSnapshotAgeMs:30000})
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
test("does not assume UTC or local calendar boundaries",async()=>{
 const window={now:5000,dayStart:4000,weekStart:1000,initialEquityUsdt:50,maxSnapshotAgeMs:10000};
 const provider=createStrategyRiskMetricsProvider({ledger:{getRiskMetrics:w=>{assert.deepEqual(w,window);return metrics;}},getRiskWindow:()=>window});
 await provider();
});


test("accepts the separately namespaced Live durable strategy ledger source", async () => {
  const live={...metrics,source:"OKX_LIVE_DURABLE_STRATEGY_LEDGER"};
  const provider=createStrategyRiskMetricsProvider({ledger:{getRiskMetrics:async()=>live},getRiskWindow:async()=>({now:2000,maxSnapshotAgeMs:30000})});
  const result=await provider();
  assert.equal(result.source,"OKX_LIVE_DURABLE_STRATEGY_LEDGER");
});
