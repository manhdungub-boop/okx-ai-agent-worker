import test from "node:test";
import assert from "node:assert/strict";
import {createOkxDemoRiskStateProvider} from "../src/okx-demo-risk-state-provider.js";
const now=1800000000000;
const position={instType:"SWAP",instId:"BTC-USDT-SWAP",ccy:"USDT",mgnMode:"isolated",posSide:"long",pos:"0.01",lever:"2",margin:"5",liqPx:"57000",avgPx:"60000",markPx:"61000"};
const accountPositionRisk={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{ts:String(now-1000),balData:[{ccy:"USDT",eq:"48.5"}],posData:[{...position}]}]};
const detailedPositions={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{...position}]};
const accountConfig={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{acctLv:"2",posMode:"long_short_mode"}]};
const leverage={source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"long",lever:"2"}]};
const instrument={instrumentId:"BTC-USDT-SWAP",contractType:"linear",settlementCurrency:"USDT",contractValue:0.01};
const snapshot={instrumentId:"BTC-USDT-SWAP",markPrice:61000,marketDataTimestamp:now-500};
const metrics={dailyRealizedLossUsdt:0.1,weeklyRealizedLossUsdt:0.2,strategyDrawdownUsdt:0.3};
function clients(overrides={}){
 const calls=[];
 const accountClient={getAccountPositionRisk:async()=>accountPositionRisk,getPositions:async()=>detailedPositions,getAccountConfig:async()=>accountConfig,getLeverageInfo:async id=>{calls.push("lev:"+id);return leverage},...overrides.accountClient};
 const publicClient={getInstrument:async id=>{calls.push("instrument:"+id);return instrument},getMarketSnapshot:async id=>{calls.push("market:"+id);return snapshot},...overrides.publicClient};
 return {accountClient,publicClient,calls};
}
test("composes timestamped Demo equity, cross-checks detailed positions and adds strategy-loss data",async()=>{
 const c=clients();const provider=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 const state=await provider();assert.equal(state.equityUsdt,48.5);assert.equal(state.openPositions.length,1);assert.equal(state.dailyRealizedLossUsdt,0.1);assert.equal(state.strategyDrawdownUsdt,0.3);assert.equal(state.accountSnapshotTimestamp,now-1000);assert.deepEqual(c.calls.sort(),["instrument:BTC-USDT-SWAP","lev:BTC-USDT-SWAP","market:BTC-USDT-SWAP"]);
});
test("does not initialize for Live or missing strategy ledger",()=>{
 const c=clients();assert.throws(()=>createOkxDemoRiskStateProvider({mode:"live",...c,getStrategyRiskMetrics:async()=>metrics}),/DEMO_MODE_REQUIRED/);
 assert.throws(()=>createOkxDemoRiskStateProvider({mode:"demo",...c}),/STRATEGY_RISK_LEDGER_REQUIRED/);
});
test("requires complete strategy loss and drawdown metrics",async()=>{
 const c=clients();const p=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>({dailyRealizedLossUsdt:0}),clock:()=>now});
 await assert.rejects(()=>p(),/STRATEGY_RISK_METRICS_INVALID/);
});
test("fails closed when account leverage differs from configured position leverage",async()=>{
 const c=clients({accountClient:{getLeverageInfo:async()=>({...leverage,data:[{...leverage.data[0],lever:"5"}]})}});
 const p=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p(),/LEVERAGE_CONFIGURATION_MISMATCH/);
});
// Empty accounts are a valid zero-exposure state; no instrument-specific lookups are needed.
test("empty account positions do not trigger per-instrument market or leverage requests",async()=>{
 const c=clients({accountClient:{getAccountPositionRisk:async()=>({...accountPositionRisk,data:[{...accountPositionRisk.data[0],posData:[]}] }),getPositions:async()=>({...detailedPositions,data:[]})}});
 const p=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 const s=await p();assert.equal(s.mode,"demo");assert.equal(s.source,"OKX_DEMO_RECONCILIATION");assert.equal(s.equityUsdt,48.5);assert.equal(s.openPositions.length,0);assert.equal(s.positionRisk.length,0);assert.equal(s.totalExposureUsdt,0);assert.equal(s.usedMarginUsdt,0);assert.equal(s.accountSnapshotTimestamp,now-1000);assert.deepEqual(c.calls,[]);
});
test("rejects stale, future-dated and malformed account-position snapshots",async()=>{
 const stale=clients({accountClient:{getAccountPositionRisk:async()=>({...accountPositionRisk,data:[{...accountPositionRisk.data[0],ts:String(now-5001)}]})}});
 const p1=createOkxDemoRiskStateProvider({mode:"demo",...stale,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p1(),/ACCOUNT_POSITION_SNAPSHOT_STALE/);
 const future=clients({accountClient:{getAccountPositionRisk:async()=>({...accountPositionRisk,data:[{...accountPositionRisk.data[0],ts:String(now+1)}]})}});
 const p2=createOkxDemoRiskStateProvider({mode:"demo",...future,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p2(),/ACCOUNT_POSITION_SNAPSHOT_STALE/);
});
test("rejects when detailed positions differ from the atomic account snapshot",async()=>{
 const c=clients({accountClient:{getPositions:async()=>({...detailedPositions,data:[{...position,pos:"0.02"}]})}});
 const p=createOkxDemoRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p(),/ACCOUNT_POSITION_SNAPSHOT_MISMATCH/);
});
