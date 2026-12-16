import test from "node:test";
import assert from "node:assert/strict";
import {createOkxLiveRiskStateProvider} from "../src/okx-live-risk-state-provider.js";
const now=1800000000000;
const position={instType:"SWAP",instId:"BTC-USDT-SWAP",ccy:"USDT",mgnMode:"isolated",posSide:"long",pos:"0.01",lever:"2",margin:"5",liqPx:"57000",avgPx:"60000",markPx:"61000"};
const accountPositionRisk={source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{ts:String(now-1000),balData:[{ccy:"USDT",eq:"48.5"}],posData:[{...position}]}]};
const detailedPositions={source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{...position}]};
const accountConfig={source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{acctLv:"2",posMode:"long_short_mode"}]};
const leverage={source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"long",lever:"2"}]};
const pendingOrders={source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[]};
const instrument={instrumentId:"BTC-USDT-SWAP",contractType:"linear",settlementCurrency:"USDT",contractValue:0.01};
const snapshot={instrumentId:"BTC-USDT-SWAP",markPrice:61000,marketDataTimestamp:now-500};
const metrics={dailyRealizedLossUsdt:0.1,weeklyRealizedLossUsdt:0.2,strategyDrawdownUsdt:0.3};
function clients(overrides={}){
 const calls=[];
 const accountClient={getAccountPositionRisk:async()=>accountPositionRisk,getPositions:async()=>detailedPositions,getAccountConfig:async()=>accountConfig,getLeverageInfo:async id=>{calls.push("lev:"+id);return leverage},getPendingOrders:async()=>pendingOrders,...overrides.accountClient};
 const publicClient={getInstrument:async id=>{calls.push("instrument:"+id);return id==="ETH-USDT-SWAP"?{...instrument,instrumentId:id,contractValue:0.1}:instrument},getMarketSnapshot:async id=>{calls.push("market:"+id);return id==="ETH-USDT-SWAP"?{instrumentId:id,markPrice:3000,marketDataTimestamp:now-500}:snapshot},...overrides.publicClient};
 return {accountClient,publicClient,calls};
}
test("composes timestamped Live equity, cross-checks detailed positions and adds strategy-loss data",async()=>{
 const c=clients();const provider=createOkxLiveRiskStateProvider({mode:"live",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 const state=await provider();assert.equal(state.equityUsdt,48.5);assert.equal(state.openPositions.length,1);assert.equal(state.dailyRealizedLossUsdt,0.1);assert.equal(state.strategyDrawdownUsdt,0.3);assert.equal(state.accountSnapshotTimestamp,now-1000);assert.equal(state.reconciled,true);assert.deepEqual(state.openOrders,[]);assert.deepEqual(c.calls.sort(),["instrument:BTC-USDT-SWAP","lev:BTC-USDT-SWAP","market:BTC-USDT-SWAP"]);
});
test("refreshes the equity ledger from the same validated account snapshot immediately before strategy metrics",async()=>{
 const c=clients();const order=[];
 const provider=createOkxLiveRiskStateProvider({
  mode:"live",...c,
  syncEquitySnapshot:async snapshot=>{order.push({kind:"equity",snapshot});},
  getStrategyRiskMetrics:async()=>{order.push({kind:"metrics"});return metrics;},
  clock:()=>now
 });
 const state=await provider();
 assert.equal(order.length,2);
 assert.equal(order[0].kind,"equity");
 assert.equal(order[0].snapshot,accountPositionRisk);
 assert.equal(order[1].kind,"metrics");
 assert.equal(state.dailyRealizedLossUsdt,metrics.dailyRealizedLossUsdt);
});

test("fails closed before reading strategy metrics when the immediate equity refresh fails",async()=>{
 const c=clients();let metricsCalls=0;
 const provider=createOkxLiveRiskStateProvider({
  mode:"live",...c,
  syncEquitySnapshot:async()=>{throw new Error("EQUITY_SNAPSHOT_EXCHANGE_DATA_STALE");},
  getStrategyRiskMetrics:async()=>{metricsCalls++;return metrics;},
  clock:()=>now
 });
 await assert.rejects(()=>provider(),/EQUITY_SNAPSHOT_EXCHANGE_DATA_STALE/);
 assert.equal(metricsCalls,0);
});

test("does not initialize for Demo or missing strategy ledger",()=>{
 const c=clients();assert.throws(()=>createOkxLiveRiskStateProvider({mode:"demo",...c,getStrategyRiskMetrics:async()=>metrics}),/LIVE_MODE_REQUIRED/);
 assert.throws(()=>createOkxLiveRiskStateProvider({mode:"live",...c}),/STRATEGY_RISK_LEDGER_REQUIRED/);
});
test("requires complete strategy loss and drawdown metrics",async()=>{
 const c=clients();const p=createOkxLiveRiskStateProvider({mode:"live",...c,getStrategyRiskMetrics:async()=>({dailyRealizedLossUsdt:0}),clock:()=>now});
 await assert.rejects(()=>p(),/STRATEGY_RISK_METRICS_INVALID/);
});
test("fails closed when account leverage differs from configured position leverage",async()=>{
 const c=clients({accountClient:{getLeverageInfo:async()=>({...leverage,data:[{...leverage.data[0],lever:"5"}]})}});
 const p=createOkxLiveRiskStateProvider({mode:"live",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p(),/LEVERAGE_CONFIGURATION_MISMATCH/);
});
test("empty account positions do not trigger per-instrument market or leverage requests",async()=>{
 const c=clients({accountClient:{getAccountPositionRisk:async()=>({...accountPositionRisk,data:[{...accountPositionRisk.data[0],posData:[]}] }),getPositions:async()=>({...detailedPositions,data:[]})}});
 const p=createOkxLiveRiskStateProvider({mode:"live",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 const s=await p();assert.equal(s.openPositions.length,0);assert.deepEqual(c.calls,[]);
});
test("rejects stale, future-dated and malformed account-position snapshots",async()=>{
 const stale=clients({accountClient:{getAccountPositionRisk:async()=>({...accountPositionRisk,data:[{...accountPositionRisk.data[0],ts:String(now-5001)}]})}});
 const p1=createOkxLiveRiskStateProvider({mode:"live",...stale,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p1(),/ACCOUNT_POSITION_SNAPSHOT_STALE/);
 const future=clients({accountClient:{getAccountPositionRisk:async()=>({...accountPositionRisk,data:[{...accountPositionRisk.data[0],ts:String(now+1)}]})}});
 const p2=createOkxLiveRiskStateProvider({mode:"live",...future,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p2(),/ACCOUNT_POSITION_SNAPSHOT_STALE/);
});
test("rejects when detailed positions differ from the atomic account snapshot",async()=>{
 const c=clients({accountClient:{getPositions:async()=>({...detailedPositions,data:[{...position,pos:"0.02"}]})}});
 const p=createOkxLiveRiskStateProvider({mode:"live",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now});
 await assert.rejects(()=>p(),/ACCOUNT_POSITION_SNAPSHOT_MISMATCH/);
});


test("maps non-reduce-only pending orders into conservative notional and margin exposure",async()=>{
 const order={instType:"SWAP",instId:"ETH-USDT-SWAP",tdMode:"isolated",posSide:"long",side:"buy",sz:"2",accFillSz:"0.5",px:"3000",lever:"2",ordType:"limit",state:"live",reduceOnly:"false",clOrdId:"pending-1"};
 const c=clients({accountClient:{getPendingOrders:async()=>({...pendingOrders,data:[order]})}});
 const state=await createOkxLiveRiskStateProvider({mode:"live",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now})();
 assert.equal(state.openOrders.length,1);assert.equal(state.openOrders[0].reduceOnly,false);assert.ok(Math.abs(state.openOrders[0].notionalUsdt-450)<1e-8);assert.ok(Math.abs(state.openOrders[0].marginUsdt-225)<1e-8);
});

test("fails closed on unsupported/cross-margin pending orders or an unpaginated full page",async()=>{
 const base={instType:"SWAP",instId:"ETH-USDT-SWAP",tdMode:"isolated",posSide:"long",side:"buy",sz:"1",accFillSz:"0",px:"3000",lever:"2",ordType:"limit",state:"live",reduceOnly:"false"};
 const cross=clients({accountClient:{getPendingOrders:async()=>({...pendingOrders,data:[{...base,tdMode:"cross"}]})}});
 await assert.rejects(()=>createOkxLiveRiskStateProvider({mode:"live",...cross,getStrategyRiskMetrics:async()=>metrics,clock:()=>now})(),/LIVE_PENDING_ORDER_INVALID/);
 const full=clients({accountClient:{getPendingOrders:async()=>({...pendingOrders,data:Array.from({length:100},(_,i)=>({...base,clOrdId:"p"+i}))})}});
 await assert.rejects(()=>createOkxLiveRiskStateProvider({mode:"live",...full,getStrategyRiskMetrics:async()=>metrics,clock:()=>now})(),/LIVE_PENDING_ORDERS_PAGINATION_REQUIRED/);
});

test("validates account and market timestamps after all remote reads complete",async()=>{
 let currentTime=now;
 const c=clients({publicClient:{getMarketSnapshot:async id=>{
  currentTime=now+200;
  return {instrumentId:id,markPrice:61000,marketDataTimestamp:now+100};
 }}});
 const state=await createOkxLiveRiskStateProvider({
  mode:"live",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>currentTime
 })();
 assert.equal(state.reconciled,true);
 assert.equal(state.accountSnapshotTimestamp,now-1000);
});
test("rejects an account snapshot that becomes stale while market reads are in flight",async()=>{
 const c=clients();
 const provider=createOkxLiveRiskStateProvider({
  mode:"live",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>now+6000,
  maxAccountSnapshotAgeMs:5000
 });
 await assert.rejects(()=>provider(),/ACCOUNT_POSITION_SNAPSHOT_STALE/);
});
test("validates pending-order market timestamps against the post-read clock",async()=>{
 let currentTime=now;
 const order={instType:"SWAP",instId:"ETH-USDT-SWAP",tdMode:"isolated",posSide:"long",side:"buy",sz:"2",accFillSz:"0.5",px:"3000",lever:"2",ordType:"limit",state:"live",reduceOnly:"false",clOrdId:"pending-fresh-market"};
 const c=clients({
  accountClient:{getPendingOrders:async()=>({...pendingOrders,data:[order]})},
  publicClient:{getMarketSnapshot:async id=>{
   currentTime=now+200;
   return {instrumentId:id,markPrice:61000,marketDataTimestamp:now+100};
  }}
 });
 const state=await createOkxLiveRiskStateProvider({
  mode:"live",...c,getStrategyRiskMetrics:async()=>metrics,clock:()=>currentTime
 })();
 assert.equal(state.openOrders.length,1);
 assert.ok(Math.abs(state.openOrders[0].notionalUsdt-450)<1e-8);
});
