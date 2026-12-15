import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadOkxLivePreviewRiskPolicy } from "../src/okx-live-preview-risk-policy.js";
import { evaluateLiveFuturesProposal } from "../src/okx-live-futures-risk-engine.js";

const raw = await readFile(new URL("../docs/okx-live-risk-policy-proposal.json", import.meta.url), "utf8");
const approved = JSON.parse(raw);
const now = 1800000000000;
const proposal = { instrumentId:"BTC-USDT-SWAP",side:"long",orderType:"limit",marginMode:"isolated",leverage:2,contracts:1,contractValue:0.0001,entryPrice:50000,markPrice:50000,stopLossPrice:49000,takeProfitPrice:52000,liquidationPrice:48000,marketDataTimestamp:now };
const state = { mode:"live",readOnly:true,source:"OKX_LIVE_RECONCILIATION",reconciled:true,equityUsdt:100,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,openPositions:[],openOrders:[] };

test("approved operator limits load for Preview validation while execution remains disabled",()=>{
 const loaded=loadOkxLivePreviewRiskPolicy(raw); assert.equal(loaded.valid,true); assert.equal(loaded.enabled,false); assert.equal(loaded.executable,false);
 assert.deepEqual(loaded.summary,{maxLossPerTradeUsdt:0.25,dailyLossLimitUsdt:1,weeklyLossLimitUsdt:2.5,maxConcurrentPositions:1,allowedInstruments:["BTC-USDT-SWAP","ETH-USDT-SWAP"],maxLeverage:2,allowedMarginModes:["isolated"],maxPositionNotionalUsdt:25,maxAggregateExposureUsdt:25});
 const evaluated=evaluateLiveFuturesProposal(proposal,state,loaded.policy,now); assert.equal(evaluated.approved,true); assert.ok(evaluated.metrics.modeledLossUsdt<=0.25);
});

test("Preview policy loader rejects any attempt to enable execution or remove preview-only fence",()=>{
 for (const patch of [{enabled:true},{notForExecution:false},{approved:false},{scope:"production"}]) { const doc={...approved,...patch}; assert.equal(loadOkxLivePreviewRiskPolicy(doc).valid,false); }
});

test("Preview policy loader rejects every changed fixed risk-policy constraint",()=>{
 const patches = [
  {capitalUsdt:99},
  {maxLossPerTradeUsdt:0.5},
  {dailyLossLimitUsdt:2},
  {weeklyLossLimitUsdt:5},
  {maxDrawdownUsdt:3},
  {maxConcurrentPositions:2},
  {maxPositionNotionalUsdt:26},
  {maxAggregateExposureUsdt:26},
  {maxLeverage:3},
  {allowedInstruments:["BTC-USDT-SWAP","DOGE-USDT-SWAP"]},
  {allowedMarginModes:["cross"]},
  {minRewardRisk:1.4},
  {maxMarketDataAgeMs:30001},
  {minLiquidationBufferPct:0.01},
  {roundTripFeeReserveRate:0},
  {fundingReserveRate:0},
  {allowedSides:["long"]},
  {allowedOrderTypes:["market"]}
 ];
 for (const patch of patches) {
  const doc=structuredClone(approved); doc.policy={...doc.policy,...patch};
  assert.equal(loadOkxLivePreviewRiskPolicy(doc).valid,false,JSON.stringify(patch));
 }
});

test("Preview policy loader rejects invalid JSON and missing approval",()=>{
 assert.equal(loadOkxLivePreviewRiskPolicy("{").valid,false); const doc=structuredClone(approved); doc.approval.approvedAt=null; assert.equal(loadOkxLivePreviewRiskPolicy(doc).valid,false);
});

test("approved policy risk engine blocks losses that exceed remaining daily and weekly budgets",()=>{
 const policy=loadOkxLivePreviewRiskPolicy(raw).policy; const baseline=evaluateLiveFuturesProposal(proposal,state,policy,now); const loss=baseline.metrics.modeledLossUsdt;
 assert.equal(evaluateLiveFuturesProposal(proposal,{...state,dailyRealizedLossUsdt:1-loss/2},policy,now).reasons[0],"DAILY_LOSS_BUDGET_EXCEEDED");
 assert.equal(evaluateLiveFuturesProposal(proposal,{...state,weeklyRealizedLossUsdt:2.5-loss/2},policy,now).reasons[0],"WEEKLY_LOSS_BUDGET_EXCEEDED");
});


test("Preview policy loader rejects sparse entries in every allowlist", () => {
 for (const field of ["allowedInstruments", "allowedMarginModes", "allowedSides", "allowedOrderTypes"]) {
  const doc = structuredClone(approved);
  doc.policy[field] = new Array(doc.policy[field].length);
  const result = loadOkxLivePreviewRiskPolicy(doc);
  assert.equal(result.valid, false, field + " must reject sparse entries");
  assert.equal(result.code, "RISK_POLICY_LIMITS_INVALID", field + " must preserve the existing error code");
 }
});
