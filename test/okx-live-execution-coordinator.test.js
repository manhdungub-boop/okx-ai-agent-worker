import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionCoordinator } from "../src/okx-live-execution-coordinator.js";
import { EXAMPLE_LIVE_FUTURES_POLICY } from "../src/okx-live-futures-risk-engine.js";

const now=1800000000000;
const instrument={instrumentId:"BTC-USDT-SWAP",instType:"SWAP",ctType:"linear",ctVal:"0.0001",
 ctValCcy:"BTC",settleCcy:"USDT",lotSz:"1",minSz:"1",tickSz:"0.1"};
const market={instrumentId:"BTC-USDT-SWAP",markPrice:60000,marketDataTimestamp:now,source:"OKX_PUBLIC_REST",authenticated:false};
const positionTiers={mode:"live",readOnly:true,source:"OKX_PUBLIC_REST",authenticated:false,
 instrumentId:"BTC-USDT-SWAP",tdMode:"isolated",data:[{uly:"BTC-USDT",tier:"1",minSz:"0",
 maxSz:"100000",mmr:"0.005",imr:"0.01",maxLever:"100"}]};
const riskState={mode:"live",source:"OKX_LIVE_RECONCILIATION",readOnly:true,reconciled:true,equityUsdt:50,
 openPositions:[],openOrders:[],positionRisk:[],dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,
 strategyDrawdownUsdt:0,accountSnapshotTimestamp:now,positionMode:"net_mode"};
const proposal={instrumentId:"BTC-USDT-SWAP",direction:"long",contracts:"1",entryPrice:"60000",
 markPrice:"1",stopLossPrice:"59000",takeProfitPrice:"63000",liquidationPrice:"57000",
 leverage:2,marketDataTimestamp:now-60000,marginMode:"isolated",orderType:"limit"};
function fixture({marketSnapshot=market,policy=EXAMPLE_LIVE_FUTURES_POLICY}={}){
 let counter=0;
 const cryptoProvider={randomUUID(){counter++;return "00000000-0000-4000-8000-"+String(counter).padStart(12,"0");}};
 const calls={ledger:[],approval:[],execution:[],reconcile:[]};
 const ledger={async getFreeze(){return {frozen:false};},async createIntent(input){calls.ledger.push(input);return {intentId:input.intentId,fingerprint:"a".repeat(64),state:"AWAITING_APPROVAL",expiresAt:input.expiresAt};}};
 const coordinator=createOkxLiveExecutionCoordinator({
  mode:"live",accountScopeId:"live-scope",getRiskState:async()=>riskState,
  publicClient:{async getInstrument(){return instrument;},async getMarketSnapshot(){return marketSnapshot;},async getPositionTiers(){return positionTiers;}},
  getLeverageInfo:async()=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"2"}]}),
  ledger,writeEnabled:true,
  approvalGate:{async approve(input){calls.approval.push(input);return {approved:true};},async reject(input){calls.approval.push(input);return {rejected:true};}},
  executionClient:{async submitApprovedIntent(input){calls.execution.push(input);return {submitted:true};}},
  getKillSwitchState:async()=>({active:false}),reconciler:{async reconcileIntent(id){calls.reconcile.push(id);return {status:"RECONCILED"};}},
  cryptoProvider,clock:()=>now,policy
 });
 return {coordinator,calls};
}
test("coordinator builds a fresh risk-approved intent with server-generated IDs",async()=>{
 const {coordinator,calls}=fixture();
 const result=await coordinator.propose({proposal,sessionSecret:"A".repeat(43)});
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
 await assert.rejects(()=>coordinator.propose({proposal,sessionSecret:"A".repeat(43)}),/FRESH_PUBLIC_MARKET_SNAPSHOT_REQUIRED/);
 assert.equal(calls.ledger.length,0);
});
test("coordinator enforces tighter approved leverage and market-data caps",async()=>{
 const leverage=fixture({policy:{...EXAMPLE_LIVE_FUTURES_POLICY,maxLeverage:1}});
 const leverageResult=await leverage.coordinator.propose({proposal,sessionSecret:"A".repeat(43)});
 assert.equal(leverageResult.created,false);
 assert.deepEqual(leverageResult.risk.reasons,["LEVERAGE_LIMIT"]);
 assert.equal(leverage.calls.ledger.length,0);
 const freshness=fixture({marketSnapshot:{...market,marketDataTimestamp:now-6000},policy:{...EXAMPLE_LIVE_FUTURES_POLICY,maxMarketDataAgeMs:5000}});
 await assert.rejects(()=>freshness.coordinator.propose({proposal,sessionSecret:"A".repeat(43)}),/FRESH_PUBLIC_MARKET_SNAPSHOT_REQUIRED/);
 assert.equal(freshness.calls.ledger.length,0);
});
test("coordinator delegates approval, rejection, execution and reconciliation to gated modules",async()=>{
 const {coordinator,calls}=fixture();
 const approval={sessionSecret:"A".repeat(43),request:{},intentId:"intent-1",fingerprint:"a".repeat(64),confirmationPhrase:"APPROVE intent-1"};
 assert.equal((await coordinator.approve(approval)).approved,true);
 assert.equal((await coordinator.reject({...approval,confirmationPhrase:"REJECT intent-1"})).rejected,true);
 assert.equal((await coordinator.submitApproved({intentId:"intent-1",fingerprint:"a".repeat(64)})).submitted,true);
 assert.equal((await coordinator.reconcile("intent-1")).status,"RECONCILED");
 assert.equal(calls.approval.length,2);
 assert.equal(calls.execution.length,1);
 assert.deepEqual(calls.reconcile,["intent-1"]);
});
test("coordinator rejects Demo mode",()=>{
 assert.throws(()=>createOkxLiveExecutionCoordinator({mode:"demo"}),/LIVE_MODE_REQUIRED/);
});


test("Live coordinator keeps writes disabled by default and blocks when ledger freeze is active", async () => {
  const {coordinator}=fixture();
  assert.equal(coordinator.writeEnabled,true);
  const base=fixture();
  // Rebuild with the same safe dependencies but without the explicit write flag.
  const disabled=createOkxLiveExecutionCoordinator({mode:"live",accountScopeId:"live-scope",getRiskState:async()=>riskState,publicClient:{getInstrument:async()=>instrument,getMarketSnapshot:async()=>market,getPositionTiers:async()=>positionTiers},getLeverageInfo:async()=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"2"}]}),ledger:{createIntent:async()=>({}),getFreeze:async()=>({frozen:false})},approvalGate:{approve:async()=>({}),reject:async()=>({})},reconciler:{reconcileIntent:async()=>({})},policy:EXAMPLE_LIVE_FUTURES_POLICY,cryptoProvider:{randomUUID:()=>"00000000-0000-4000-8000-000000000001"},clock:()=>now});
  assert.equal(disabled.writeEnabled,false);
  await assert.rejects(disabled.submitApproved({intentId:"i",fingerprint:"a".repeat(64)}),/LIVE_ORDER_WRITES_DISABLED/);
  const frozen=createOkxLiveExecutionCoordinator({mode:"live",accountScopeId:"live-scope",getRiskState:async()=>riskState,publicClient:{getInstrument:async()=>instrument,getMarketSnapshot:async()=>market,getPositionTiers:async()=>positionTiers},getLeverageInfo:async()=>({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"2"}]}),ledger:{createIntent:async()=>({}),getFreeze:async()=>({frozen:true})},approvalGate:{approve:async()=>({}),reject:async()=>({})},executionClient:{submitApprovedIntent:async()=>({submitted:true})},reconciler:{reconcileIntent:async()=>({})},policy:EXAMPLE_LIVE_FUTURES_POLICY,writeEnabled:true,cryptoProvider:{randomUUID:()=>"00000000-0000-4000-8000-000000000001"},clock:()=>now});
  await assert.rejects(frozen.submitApproved({intentId:"i",fingerprint:"a".repeat(64)}),/LIVE_ACCOUNT_FROZEN/);
});
