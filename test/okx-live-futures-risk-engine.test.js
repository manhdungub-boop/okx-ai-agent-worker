import test from "node:test";
import assert from "node:assert/strict";
import { evaluateLiveFuturesProposal, EXAMPLE_LIVE_FUTURES_POLICY } from "../src/okx-live-futures-risk-engine.js";

const now = 1800000000000;
const proposal = {
  instrumentId: "BTC-USDT-SWAP", side: "long", orderType: "limit", marginMode: "isolated",
  leverage: 2, contracts: 1, contractValue: 0.0001, entryPrice: 50000, markPrice: 50000,
  stopLossPrice: 49000, takeProfitPrice: 52000, liquidationPrice: 48000,
  marketDataTimestamp: now
};
const state = {
  mode: "live", readOnly: true, source: "OKX_LIVE_RECONCILIATION", reconciled: true,
  equityUsdt: 100, dailyRealizedLossUsdt: 0, weeklyRealizedLossUsdt: 0,
  strategyDrawdownUsdt: 0, openPositions: [], openOrders: []
};


test("Live risk evaluator rejects a missing explicit policy instead of applying example defaults", () => {
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, state, undefined, now),
    { approved: false, reasons: ["INVALID_POLICY"] });
});

test("Live risk evaluator approves only a fresh, reconciled, bounded Live proposal", () => {
  const result = evaluateLiveFuturesProposal(proposal, state, EXAMPLE_LIVE_FUTURES_POLICY, now);
  assert.equal(result.approved, true);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.metrics.notionalUsdt, 5);
  assert.ok(result.metrics.modeledLossUsdt <= EXAMPLE_LIVE_FUTURES_POLICY.maxLossPerTradeUsdt);
});

test("Live risk evaluator fails closed on Demo or untrusted account state", () => {
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, mode: "demo" }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["UNTRUSTED_LIVE_RISK_STATE"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, reconciled: false }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["UNTRUSTED_LIVE_RISK_STATE"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, source: "OKX_DEMO_RECONCILIATION" }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["UNTRUSTED_LIVE_RISK_STATE"] });
});

test("Live risk evaluator fails closed when the reconciled position snapshot is missing or malformed", () => {
  const { openPositions, ...missing } = state;
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, missing, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["INVALID_LIVE_POSITION_STATE"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, openPositions: null }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["INVALID_LIVE_POSITION_STATE"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, openPositions: {} }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["INVALID_LIVE_POSITION_STATE"] });
});

test("Live risk evaluator requires loss metrics and fresh market data", () => {
  const { dailyRealizedLossUsdt, ...missing } = state;
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, missing, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["LIVE_STRATEGY_RISK_METRICS_REQUIRED"] });
  assert.deepEqual(evaluateLiveFuturesProposal({ ...proposal, marketDataTimestamp: now - 30001 }, state, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["STALE_MARKET_DATA"] });
});

test("Live risk evaluator enforces leverage, per-trade loss and daily stop", () => {
  assert.deepEqual(evaluateLiveFuturesProposal({ ...proposal, leverage: 3 }, state, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["LEVERAGE_LIMIT"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, dailyRealizedLossUsdt: 0.5 }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["DAILY_LOSS_STOP"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, state, { ...EXAMPLE_LIVE_FUTURES_POLICY, maxLossPerTradeUsdt: 0.05 }, now),
    { approved: false, reasons: ["PER_TRADE_LOSS_LIMIT"] });
});


test("Live risk evaluator reserves modeled loss against remaining daily, weekly and drawdown budgets", () => {
  const modeledLoss = evaluateLiveFuturesProposal(proposal, state, EXAMPLE_LIVE_FUTURES_POLICY, now).metrics.modeledLossUsdt;
  assert.ok(modeledLoss > 0);
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, dailyRealizedLossUsdt: EXAMPLE_LIVE_FUTURES_POLICY.dailyLossLimitUsdt - modeledLoss / 2 }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["DAILY_LOSS_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, weeklyRealizedLossUsdt: EXAMPLE_LIVE_FUTURES_POLICY.weeklyLossLimitUsdt - modeledLoss / 2 }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["WEEKLY_LOSS_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, strategyDrawdownUsdt: EXAMPLE_LIVE_FUTURES_POLICY.maxDrawdownUsdt - modeledLoss / 2 }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["DRAWDOWN_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, dailyRealizedLossUsdt: EXAMPLE_LIVE_FUTURES_POLICY.dailyLossLimitUsdt - modeledLoss }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["DAILY_LOSS_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, weeklyRealizedLossUsdt: EXAMPLE_LIVE_FUTURES_POLICY.weeklyLossLimitUsdt - modeledLoss }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["WEEKLY_LOSS_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, strategyDrawdownUsdt: EXAMPLE_LIVE_FUTURES_POLICY.maxDrawdownUsdt - modeledLoss }, EXAMPLE_LIVE_FUTURES_POLICY, now),
    { approved: false, reasons: ["DRAWDOWN_BUDGET_EXCEEDED"] });
});

test("Live risk evaluator blocks duplicate instruments and excessive aggregate exposure", () => {
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, {
    ...state, openPositions: [{ instrumentId: "BTC-USDT-SWAP", notionalUsdt: 5, marginUsdt: 2.5 }]
  }, EXAMPLE_LIVE_FUTURES_POLICY, now), { approved: false, reasons: ["DUPLICATE_OPEN_INSTRUMENT"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, {
    ...state, openPositions: [{ instrumentId: "ETH-USDT-SWAP", notionalUsdt: 50, marginUsdt: 10 }]
  }, EXAMPLE_LIVE_FUTURES_POLICY, now), { approved: false, reasons: ["AGGREGATE_EXPOSURE_LIMIT"] });
});


test("Live risk evaluator includes non-reduce-only pending orders in aggregate exposure", () => {
  const withPending={...state,openOrders:[{instrumentId:"ETH-USDT-SWAP",reduceOnly:false,notionalUsdt:49,marginUsdt:24.5}]};
  assert.deepEqual(evaluateLiveFuturesProposal(proposal,withPending,EXAMPLE_LIVE_FUTURES_POLICY,now),
    {approved:false,reasons:["AGGREGATE_EXPOSURE_LIMIT"]});
});

test("Live risk evaluator blocks a pending order on the proposed instrument and ignores reduce-only orders", () => {
  const sameInstrument={...state,openOrders:[{instrumentId:"BTC-USDT-SWAP",reduceOnly:false,notionalUsdt:1,marginUsdt:0.5}]};
  assert.deepEqual(evaluateLiveFuturesProposal(proposal,sameInstrument,EXAMPLE_LIVE_FUTURES_POLICY,now),
    {approved:false,reasons:["DUPLICATE_OPEN_INSTRUMENT"]});
  const reduceOnly={...state,openOrders:[{instrumentId:"BTC-USDT-SWAP",reduceOnly:true,notionalUsdt:0,marginUsdt:0}]};
  assert.equal(evaluateLiveFuturesProposal(proposal,reduceOnly,EXAMPLE_LIVE_FUTURES_POLICY,now).approved,true);
});

test("Live risk evaluator rejects missing or malformed pending-order snapshots", () => {
  const {openOrders,...missing}=state;
  assert.deepEqual(evaluateLiveFuturesProposal(proposal,missing,EXAMPLE_LIVE_FUTURES_POLICY,now),
    {approved:false,reasons:["INVALID_LIVE_OPEN_ORDER_STATE"]});
  assert.deepEqual(evaluateLiveFuturesProposal(proposal,{...state,openOrders:[{instrumentId:"ETH-USDT-SWAP",reduceOnly:false}]},EXAMPLE_LIVE_FUTURES_POLICY,now),
    {approved:false,reasons:["INVALID_LIVE_OPEN_ORDER_STATE"]});
});


test("Live risk evaluator uses conservative fixed-point units at loss-budget boundaries", () => {
  // The base proposal models 0.11 USDT of loss; binary floats can represent the sum slightly above 0.11.
  const policy = { ...EXAMPLE_LIVE_FUTURES_POLICY, maxLossPerTradeUsdt: 0.12, roundTripFeeReserveRate: 0.00100000001 };
  assert.equal(evaluateLiveFuturesProposal(proposal, state, policy, now).approved, true);
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, state, { ...policy, maxLossPerTradeUsdt: 0.109999999 }, now),
    { approved: false, reasons: ["PER_TRADE_LOSS_LIMIT"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, dailyRealizedLossUsdt: 0.39 }, policy, now),
    { approved: false, reasons: ["DAILY_LOSS_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, weeklyRealizedLossUsdt: 0.89 }, policy, now),
    { approved: false, reasons: ["WEEKLY_LOSS_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, strategyDrawdownUsdt: 2.39 }, policy, now),
    { approved: false, reasons: ["DRAWDOWN_BUDGET_EXCEEDED"] });
  // These cases would pass with the previous floating-point boundary checks.
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, state,
    { ...policy, maxLossPerTradeUsdt: 0.110000005 }, now),
    { approved: false, reasons: ["PER_TRADE_LOSS_LIMIT"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal,
    { ...state, dailyRealizedLossUsdt: 0.389999995 }, policy, now),
    { approved: false, reasons: ["DAILY_LOSS_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal,
    { ...state, weeklyRealizedLossUsdt: 0.889999995 }, policy, now),
    { approved: false, reasons: ["WEEKLY_LOSS_BUDGET_EXCEEDED"] });
  assert.deepEqual(evaluateLiveFuturesProposal(proposal,
    { ...state, strategyDrawdownUsdt: 2.389999995 }, policy, now),
    { approved: false, reasons: ["DRAWDOWN_BUDGET_EXCEEDED"] });
});


test("Live risk evaluator handles binary-float addition at exact daily hard-stop boundaries", () => {
  const policy = { ...EXAMPLE_LIVE_FUTURES_POLICY, dailyLossLimitUsdt: 0.8 };
  const observedLoss = 0.1 + 0.7;
  assert.equal(observedLoss, 0.7999999999999999);
  assert.deepEqual(evaluateLiveFuturesProposal(proposal, { ...state, dailyRealizedLossUsdt: observedLoss }, policy, now),
    { approved: false, reasons: ["DAILY_LOSS_STOP"] });
});


test("Live risk evaluator compares reward-risk thresholds without floating-point division approval drift", () => {
  const edgeProposal = {
    ...proposal, leverage: 1, contracts: 1, contractValue: 1, entryPrice: 1, markPrice: 1,
    stopLossPrice: 0.999999999, takeProfitPrice: 1.0000001,
    liquidationPrice: 0.9
  };
  const edgePolicy = {
    ...EXAMPLE_LIVE_FUTURES_POLICY, capitalUsdt: 10, maxLossPerTradeUsdt: 0.1,
    dailyLossLimitUsdt: 1, weeklyLossLimitUsdt: 2, maxDrawdownUsdt: 5,
    maxPositionNotionalUsdt: 2, maxAggregateExposureUsdt: 2, maxLeverage: 1,
    minRewardRisk: 10 / 3, minLiquidationBufferPct: 0,
    roundTripFeeReserveRate: 2.9e-8, fundingReserveRate: 0
  };
  const edgeState = { ...state, equityUsdt: 10 };
  const result = evaluateLiveFuturesProposal(edgeProposal, edgeState, edgePolicy, now);
  assert.deepEqual(result, { approved: false, reasons: ["REWARD_RISK_TOO_LOW"] });
});


test("Live risk evaluator computes large modeled costs without float intermediates", () => {
  const largeProposal = {
    ...proposal, leverage: 1, contracts: 0.91113960, contractValue: 0.26291703,
    entryPrice: 56482355.29456777, markPrice: 56482355.29456777,
    stopLossPrice: 3839647.94843296, takeProfitPrice: 60000000,
    liquidationPrice: 1000000
  };
  const largePolicy = {
    ...EXAMPLE_LIVE_FUTURES_POLICY, capitalUsdt: 50000000,
    maxLossPerTradeUsdt: 12637838.4651679,
    dailyLossLimitUsdt: 50000000, weeklyLossLimitUsdt: 50000000,
    maxDrawdownUsdt: 50000000, maxPositionNotionalUsdt: 50000000,
    maxAggregateExposureUsdt: 50000000, maxLeverage: 1,
    minRewardRisk: 0.000001, minLiquidationBufferPct: 0,
    roundTripFeeReserveRate: 0.001, fundingReserveRate: 0.001
  };
  const result = evaluateLiveFuturesProposal(largeProposal, { ...state, equityUsdt: 50000000 }, largePolicy, now);
  assert.deepEqual(result, { approved: false, reasons: ["PER_TRADE_LOSS_LIMIT"] });
});


test("Live risk evaluator keeps bounded metrics finite when a valid reserve rate is extremely small", () => {
  const tinyFeePolicy = { ...EXAMPLE_LIVE_FUTURES_POLICY, roundTripFeeReserveRate: 1e-310 };
  const result = evaluateLiveFuturesProposal(proposal, state, tinyFeePolicy, now);
  assert.equal(result.approved, true);
  assert.equal(result.reasons.length, 0);
  assert.ok(Number.isFinite(result.metrics.modeledLossUsdt));
});
