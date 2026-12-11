import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionProposal } from "../src/okx-live-execution-proposal-service.js";
import { EXAMPLE_LIVE_FUTURES_POLICY } from "../src/okx-live-futures-risk-engine.js";

const now=1800000000000;
const instrument={instrumentId:"BTC-USDT-SWAP",instType:"SWAP",ctType:"linear",settleCcy:"USDT",ctVal:"0.0001",ctValCcy:"BTC",lotSz:"1",minSz:"1",tickSz:"0.1"};
const proposal={
 instrumentId:"BTC-USDT-SWAP",direction:"long",contracts:"1",entryPrice:"50000.0",
 markPrice:"50000.0",stopLossPrice:"49000.0",takeProfitPrice:"52000.0",liquidationPrice:"47000.0",
 leverage:2,marketDataTimestamp:now,clientOrderId:"liveOrder0001",attachAlgoClientOrderId:"liveProtect0001"
};
const positionTiers={mode:"live",readOnly:true,source:"OKX_PUBLIC_REST",authenticated:false,
 instrumentId:"BTC-USDT-SWAP",tdMode:"isolated",data:[{uly:"BTC-USDT",tier:"1",minSz:"0",
 maxSz:"100000",mmr:"0.005",imr:"0.01",maxLever:"100"}]};
const riskState={
 mode:"live",source:"OKX_LIVE_RECONCILIATION",readOnly:true,reconciled:true,equityUsdt:50,openPositions:[],openOrders:[],
 dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,
 accountSnapshotTimestamp:now,positionMode:"net_mode",reconciledAt:now
};
function fakeLedger(){
 const calls=[];
 return {calls,async createIntent(input){calls.push(input);return {intentId:input.intentId,fingerprint:"a".repeat(64),state:"AWAITING_APPROVAL",expiresAt:input.expiresAt};}};
}
test("connects futures risk, exact SWAP payload and durable immutable intent without submitting",async()=>{
 const ledger=fakeLedger();
 const result=await createOkxLiveExecutionProposal({
  mode:"live",intentId:"intent-live-1",accountScopeId:"scope-live-1",sessionSecret:"A".repeat(43),sessionSecret:"A".repeat(43),proposal,instrument,positionTiers,riskState,
  ledger,policy:EXAMPLE_LIVE_FUTURES_POLICY,now,expiresAt:now+60000
 });
 assert.equal(result.created,true);
 assert.equal(result.status,"AWAITING_HUMAN_APPROVAL");
 assert.equal(result.payloadChecks.submissionAuthorized,false);
 assert.equal(ledger.calls.length,1);
 const saved=ledger.calls[0];
 assert.equal(saved.proposal.orderBodyJson,JSON.stringify(result.orderBody));
 assert.equal(saved.proposal.clientOrderId,"liveOrder0001");
 assert.equal(saved.proposal.algoClientOrderId,"liveProtect0001");
 assert.equal(saved.riskDecision.approved,true);
 assert.equal(saved.proposal.modeledLossUnits,saved.riskDecision.metrics.modeledLossUnits);
 assert.match(saved.proposal.modeledLossUnits,/^[1-9][0-9]*$/);
 assert.notEqual(saved.proposal.liquidationPrice,proposal.liquidationPrice);
 assert.equal(saved.proposal.liquidationEstimate.source,"OKX_ISOLATED_USDT_TIER_FORMULA");
 assert.equal(saved.riskDecision.snapshot.observedAt,now);
 assert.equal(saved.riskDecision.policy.maxSnapshotAgeMs,5000);
});
test("does not create a durable intent when Risk Engine denies the proposal",async()=>{
 const ledger=fakeLedger();
 const result=await createOkxLiveExecutionProposal({
  mode:"live",intentId:"intent-denied",accountScopeId:"scope-live-1",
  proposal:{...proposal,leverage:9},instrument,positionTiers,riskState,ledger,now,expiresAt:now+60000
 });
 assert.equal(result.created,false);
 assert.equal(result.status,"RISK_REJECTED");
 assert.equal(ledger.calls.length,0);
});
test("rejects stale or untrusted account snapshot before creating an intent",async()=>{
 const ledger=fakeLedger();
 await assert.rejects(()=>createOkxLiveExecutionProposal({
  mode:"live",intentId:"intent-stale",accountScopeId:"scope-live-1",proposal,instrument,positionTiers,
  riskState:{...riskState,accountSnapshotTimestamp:now-6000},ledger,now,expiresAt:now+60000
 }),/TRUSTED_LIVE_RISK_STATE_REQUIRED/);
 assert.equal(ledger.calls.length,0);
});
