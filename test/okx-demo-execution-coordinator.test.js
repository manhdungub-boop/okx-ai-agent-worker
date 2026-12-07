import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoExecutionCoordinator } from "../src/okx-demo-execution-coordinator.js";
import { DEFAULT_FUTURES_POLICY } from "../src/futures-risk-engine.js";

const now=1800000000000;
const instrument={instrumentId:"BTC-USDT-SWAP",instType:"SWAP",ctType:"linear",ctVal:"0.0001",
 ctValCcy:"BTC",settleCcy:"USDT",lotSz:"1",minSz:"1",tickSz:"0.1"};
const market={instrumentId:"BTC-USDT-SWAP",markPrice:60000,marketDataTimestamp:now,source:"OKX_PUBLIC_REST",authenticated:false};
const positionTiers={mode:"demo",readOnly:true,source:"OKX_PUBLIC_REST",authenticated:false,
 instrumentId:"BTC-USDT-SWAP",tdMode:"isolated",data:[{uly:"BTC-USDT",tier:"1",minSz:"0",
 maxSz:"100000",mmr:"0.005",imr:"0.01",maxLever:"100"}]};
const riskState={mode:"demo",source:"OKX_DEMO_RECONCILIATION",readOnly:true,equityUsdt:50,
 openPositions:[],positionRisk:[],dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,
 strategyDrawdownUsdt:0,accountSnapshotTimestamp:now,positionMode:"net_mode"};
const proposal={instrumentId:"BTC-USDT-SWAP",direction:"long",contracts:"1",entryPrice:"60000",
 markPrice:"1",stopLossPrice:"59000",takeProfitPrice:"63000",liquidationPrice:"57000",
 leverage:2,marketDataTimestamp:now-60000,marginMode:"isolated",orderType:"limit"};
function fixture({marketSnapshot=market,strategySignal="BULLISH_SETUP",backtestPassed=true,candleTimestamp=now-300000,backtestTimestamp=candleTimestamp}={}){
 let counter=0;
 const cryptoProvider={randomUUID(){counter++;return "00000000-0000-4000-8000-"+String(counter).padStart(12,"0");}};
 const calls={ledger:[],approval:[],execution:[],reconcile:[]};
 const ledger={async createIntent(input){calls.ledger.push(input);return {intentId:input.intentId,fingerprint:"a".repeat(64),state:"AWAITING_APPROVAL",expiresAt:input.expiresAt};}};
 const coordinator=createOkxDemoExecutionCoordinator({
  mode:"demo",accountScopeId:"demo-scope",getRiskState:async()=>riskState,
  publicClient:{async getInstrument(){return instrument;},async getMarketSnapshot(){return marketSnapshot;},async getPositionTiers(){return positionTiers;}},
  getLeverageInfo:async()=>({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"2"}]}),
  ledger,
  approvalGate:{async approve(input){calls.approval.push(input);return {approved:true};},async reject(input){calls.approval.push(input);return {rejected:true};}},
  executionClient:{async submitApprovedIntent(input){calls.execution.push(input);return {submitted:true};}},
  reconciler:{async reconcileIntent(id){calls.reconcile.push(id);return {status:"RECONCILED"};}},
  strategyScanner:{async scanInstrument(instrumentId){return {instrumentId,signal:{instrument:instrumentId,strategy:"EMA_CROSS_LONG_V1",signal:strategySignal,readOnly:true,ordersSubmitted:false,candle:{timestamp:candleTimestamp,closed:true}},market:{marketDataTimestamp:now}};}},
  strategyBacktestProvider:{async runInstrument(instrumentId){return {mode:"demo",source:"OKX_PUBLIC_CLOSED_CANDLE_BACKTEST",readOnly:true,ordersSubmitted:false,strategy:"EMA_CROSS_LONG_V1",instrumentId,eligibleForDemoProposal:backtestPassed,lastCandleTimestamp:backtestTimestamp,gate:{passed:backtestPassed},outOfSample:{tradeCount:backtestPassed?30:29,expectancyPct:backtestPassed?0.1:-0.1,profitFactor:backtestPassed?1.3:0.9,maxDrawdownPct:backtestPassed?4:6}};}},
  cryptoProvider,clock:()=>now,policy:DEFAULT_FUTURES_POLICY
 });
 return {coordinator,calls};
}
test("coordinator builds a fresh risk-approved intent with server-generated IDs",async()=>{
 const {coordinator,calls}=fixture();
 const result=await coordinator.propose({proposal});
 assert.equal(result.created,true);
 assert.equal(result.status,"AWAITING_HUMAN_APPROVAL");
 assert.equal(calls.ledger.length,1);
 const saved=calls.ledger[0];
 assert.equal(saved.proposal.markPrice,"60000");
 assert.equal(saved.proposal.marketDataTimestamp,now);
 assert.equal(saved.proposal.clientOrderId.length,32);
 assert.equal(saved.proposal.algoClientOrderId.length,32);
 assert.notEqual(saved.proposal.clientOrderId,saved.proposal.algoClientOrderId);
 assert.equal(saved.proposal.contractValue,"0.0001");
 assert.equal(saved.proposal.liquidationEstimate.source,"OKX_ISOLATED_USDT_TIER_FORMULA");
 assert.notEqual(saved.proposal.liquidationPrice,proposal.liquidationPrice);
 assert.equal(saved.riskDecision.approved,true);
});
test("coordinator refuses stale public market data before writing an intent",async()=>{
 const {coordinator,calls}=fixture({marketSnapshot:{...market,marketDataTimestamp:now-60000}});
 await assert.rejects(()=>coordinator.propose({proposal}),/FRESH_PUBLIC_MARKET_SNAPSHOT_REQUIRED/);
 assert.equal(calls.ledger.length,0);
});
test("coordinator refuses to create an intent unless the live scanner confirms the exact bullish strategy",async()=>{
 const {coordinator,calls}=fixture({strategySignal:"WAIT"});
 await assert.rejects(()=>coordinator.propose({proposal}),/STRATEGY_SIGNAL_GATE_NOT_PASSED/);
 assert.equal(calls.ledger.length,0);
});test("coordinator refuses a bullish signal when its closed candle is stale",async()=>{
 const {coordinator,calls}=fixture({candleTimestamp:now-1200000});
 await assert.rejects(()=>coordinator.propose({proposal}),/STRATEGY_SIGNAL_GATE_NOT_PASSED/);
 assert.equal(calls.ledger.length,0);
});
test("coordinator refuses a backtest evaluated on a different candle than the live signal",async()=>{
 const {coordinator,calls}=fixture({backtestTimestamp:now-600000});
 await assert.rejects(()=>coordinator.propose({proposal}),/STRATEGY_BACKTEST_GATE_NOT_PASSED/);
 assert.equal(calls.ledger.length,0);
});
test("coordinator refuses proposals when the out-of-sample backtest gate fails",async()=>{
 const {coordinator,calls}=fixture({backtestPassed:false});
 await assert.rejects(()=>coordinator.propose({proposal}),/STRATEGY_BACKTEST_GATE_NOT_PASSED/);
 assert.equal(calls.ledger.length,0);
});
test("coordinator delegates approval, rejection, execution and reconciliation to gated modules",async()=>{
 const {coordinator,calls}=fixture();
 const approval={request:{},intentId:"intent-1",fingerprint:"a".repeat(64),confirmationPhrase:"APPROVE intent-1"};
 assert.equal((await coordinator.approve(approval)).approved,true);
 assert.equal((await coordinator.reject({...approval,confirmationPhrase:"REJECT intent-1"})).rejected,true);
 assert.equal((await coordinator.submitApproved({intentId:"intent-1",fingerprint:"a".repeat(64)})).submitted,true);
 assert.equal((await coordinator.reconcile("intent-1")).status,"RECONCILED");
 assert.equal(calls.approval.length,2);
 assert.equal(calls.execution.length,1);
 assert.deepEqual(calls.reconcile,["intent-1"]);
});
test("coordinator cannot be constructed for Live mode",()=>{
 assert.throws(()=>createOkxDemoExecutionCoordinator({mode:"live"}),/DEMO_MODE_REQUIRED/);
});
