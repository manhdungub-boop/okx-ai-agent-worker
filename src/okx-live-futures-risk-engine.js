// Illustrative test fixture only. Production callers must supply an operator-approved policy.
export const EXAMPLE_LIVE_FUTURES_POLICY = Object.freeze({
  capitalUsdt: 50,
  maxLossPerTradeUsdt: 0.25,
  dailyLossLimitUsdt: 0.5,
  weeklyLossLimitUsdt: 1,
  maxDrawdownUsdt: 2.5,
  maxConcurrentPositions: 2,
  maxPositionNotionalUsdt: 25,
  maxAggregateExposureUsdt: 50,
  allowedInstruments: ["BTC-USDT-SWAP", "ETH-USDT-SWAP"],
  allowedSides: ["long", "short"],
  allowedOrderTypes: ["limit"],
  allowedMarginModes: ["isolated"],
  maxLeverage: 2,
  minRewardRisk: 1.5,
  maxMarketDataAgeMs: 30000,
  minLiquidationBufferPct: 0.02,
  roundTripFeeReserveRate: 0.001,
  fundingReserveRate: 0.001
});

const positive = n => Number.isFinite(n) && n > 0;
const nonNegative = n => Number.isFinite(n) && n >= 0;
const deny = reason => ({ approved: false, reasons: [reason] });
const validPolicy = p =>
  p && typeof p === "object" &&
  positive(p.capitalUsdt) && positive(p.maxLossPerTradeUsdt) &&
  positive(p.dailyLossLimitUsdt) && positive(p.weeklyLossLimitUsdt) &&
  positive(p.maxDrawdownUsdt) && Number.isInteger(p.maxConcurrentPositions) && p.maxConcurrentPositions > 0 &&
  positive(p.maxPositionNotionalUsdt) && positive(p.maxAggregateExposureUsdt) &&
  Number.isInteger(p.maxLeverage) && p.maxLeverage >= 1 &&
  positive(p.minRewardRisk) && nonNegative(p.maxMarketDataAgeMs) &&
  nonNegative(p.minLiquidationBufferPct) &&
  nonNegative(p.roundTripFeeReserveRate) && nonNegative(p.fundingReserveRate) &&
  Array.isArray(p.allowedInstruments) && p.allowedInstruments.length > 0 &&
  Array.isArray(p.allowedSides) && p.allowedSides.length > 0 &&
  Array.isArray(p.allowedOrderTypes) && p.allowedOrderTypes.length > 0 &&
  Array.isArray(p.allowedMarginModes) && p.allowedMarginModes.length > 0;

/**
 * Independent Live risk evaluation only. This module has no exchange client,
 * signer, order, cancellation, transfer, or withdrawal capability.
 * It fails closed unless the caller supplies a fresh, reconciled Live snapshot
 * and explicit realized-loss/drawdown metrics from a trusted Live ledger.
 */
export function evaluateLiveFuturesProposal(p, s = {}, policy, now = Date.now()) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return deny("INVALID_PROPOSAL");
  if (!validPolicy(policy)) return deny("INVALID_POLICY");
  if (!s || s.mode !== "live" || s.readOnly !== true ||
      s.source !== "OKX_LIVE_RECONCILIATION" || s.reconciled !== true) {
    return deny("UNTRUSTED_LIVE_RISK_STATE");
  }
  if (!["dailyRealizedLossUsdt", "weeklyRealizedLossUsdt", "strategyDrawdownUsdt"]
    .every(key => Object.hasOwn(s, key) && nonNegative(s[key]))) {
    return deny("LIVE_STRATEGY_RISK_METRICS_REQUIRED");
  }
  if (!policy.allowedInstruments.includes(p.instrumentId)) return deny("INSTRUMENT_NOT_ALLOWED");
  if (!policy.allowedSides.includes(p.side)) return deny("SIDE_NOT_ALLOWED");
  if (!policy.allowedOrderTypes.includes(p.orderType)) return deny("ORDER_TYPE_NOT_ALLOWED");
  if (!policy.allowedMarginModes.includes(p.marginMode)) return deny("MARGIN_MODE_NOT_ALLOWED");
  if (!Number.isInteger(p.leverage) || p.leverage < 1 || p.leverage > policy.maxLeverage) return deny("LEVERAGE_LIMIT");
  if (![p.contracts, p.contractValue, p.entryPrice, p.markPrice, p.stopLossPrice, p.takeProfitPrice, p.liquidationPrice].every(positive)) {
    return deny("INVALID_CONTRACT_OR_PRICE");
  }
  if (!Number.isFinite(p.marketDataTimestamp) || !Number.isFinite(now) ||
      p.marketDataTimestamp > now) return deny("INVALID_MARKET_DATA_TIMESTAMP");
  if (now - p.marketDataTimestamp > policy.maxMarketDataAgeMs) return deny("STALE_MARKET_DATA");

  const isLong = p.side === "long";
  if (isLong) {
    if (!(p.stopLossPrice < p.entryPrice && p.takeProfitPrice > p.entryPrice &&
        p.liquidationPrice < p.stopLossPrice)) return deny("INVALID_LONG_PRICE_ORDER");
    if ((p.stopLossPrice - p.liquidationPrice) / p.entryPrice < policy.minLiquidationBufferPct) {
      return deny("LIQUIDATION_BUFFER_TOO_SMALL");
    }
  } else {
    if (!(p.stopLossPrice > p.entryPrice && p.takeProfitPrice < p.entryPrice &&
        p.liquidationPrice > p.stopLossPrice)) return deny("INVALID_SHORT_PRICE_ORDER");
    if ((p.liquidationPrice - p.stopLossPrice) / p.entryPrice < policy.minLiquidationBufferPct) {
      return deny("LIQUIDATION_BUFFER_TOO_SMALL");
    }
  }

  const notional = p.contracts * p.contractValue * p.entryPrice;
  const stopDistance = Math.abs(p.entryPrice - p.stopLossPrice);
  const targetDistance = Math.abs(p.takeProfitPrice - p.entryPrice);
  const grossLoss = p.contracts * p.contractValue * stopDistance;
  const grossReward = p.contracts * p.contractValue * targetDistance;
  const feeReserve = notional * policy.roundTripFeeReserveRate;
  const fundingReserve = notional * policy.fundingReserveRate;
  const modeledLoss = grossLoss + feeReserve + fundingReserve;
  const marginRequired = notional / p.leverage;
  const rewardRisk = grossReward / modeledLoss;
  if (![notional, grossLoss, grossReward, feeReserve, fundingReserve, modeledLoss, marginRequired, rewardRisk].every(Number.isFinite) ||
      !positive(notional) || !positive(grossLoss) || !positive(grossReward) || !positive(modeledLoss)) {
    return deny("INVALID_RISK_METRICS");
  }
  if (notional > policy.maxPositionNotionalUsdt) return deny("POSITION_NOTIONAL_LIMIT");
  if (modeledLoss > policy.maxLossPerTradeUsdt) return deny("PER_TRADE_LOSS_LIMIT");
  if (!positive(s.equityUsdt)) return deny("INVALID_LIVE_EQUITY");
  const riskCapitalUsdt = Math.min(s.equityUsdt, policy.capitalUsdt);
  if (marginRequired > riskCapitalUsdt) return deny("INSUFFICIENT_LIVE_MARGIN");

  // Reserve the proposed trade's modeled loss against every remaining loss budget.
  // Checking only realized loss would allow a trade to cross a hard stop.
  if (s.dailyRealizedLossUsdt >= policy.dailyLossLimitUsdt) return deny("DAILY_LOSS_STOP");
  if (s.dailyRealizedLossUsdt + modeledLoss >= policy.dailyLossLimitUsdt) return deny("DAILY_LOSS_BUDGET_EXCEEDED");
  if (s.weeklyRealizedLossUsdt >= policy.weeklyLossLimitUsdt) return deny("WEEKLY_LOSS_STOP");
  if (s.weeklyRealizedLossUsdt + modeledLoss >= policy.weeklyLossLimitUsdt) return deny("WEEKLY_LOSS_BUDGET_EXCEEDED");
  if (s.strategyDrawdownUsdt >= policy.maxDrawdownUsdt) return deny("DRAWDOWN_STOP");
  if (s.strategyDrawdownUsdt + modeledLoss >= policy.maxDrawdownUsdt) return deny("DRAWDOWN_BUDGET_EXCEEDED");

  // A missing position snapshot is not equivalent to a verified flat account.
  // Fail closed: only an explicit reconciled array can establish current exposure.
  if (!Array.isArray(s.openPositions)) return deny("INVALID_LIVE_POSITION_STATE");
  if (!Array.isArray(s.openOrders)) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
  const positions = s.openPositions;
  const openOrders = s.openOrders;
  if (openOrders.some(order => !order || typeof order.reduceOnly !== "boolean")) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
  const exposureInstruments = new Set(positions.map(position => position?.instrumentId));
  let exposure = 0, usedMargin = 0;
  for (const position of positions) {
    if (!position || typeof position.instrumentId !== "string" ||
        !positive(position.notionalUsdt) || !positive(position.marginUsdt)) return deny("INVALID_LIVE_POSITION_STATE");
    if (position.instrumentId === p.instrumentId) return deny("DUPLICATE_OPEN_INSTRUMENT");
    exposure += position.notionalUsdt;
    usedMargin += position.marginUsdt;
    if (!Number.isFinite(exposure) || !Number.isFinite(usedMargin)) return deny("INVALID_LIVE_POSITION_STATE");
  }
  for (const order of openOrders) {
    if (order.reduceOnly) continue;
    if (typeof order.instrumentId !== "string" || !positive(order.notionalUsdt) || !positive(order.marginUsdt)) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
    if (order.instrumentId === p.instrumentId) return deny("DUPLICATE_OPEN_INSTRUMENT");
    exposure += order.notionalUsdt;
    usedMargin += order.marginUsdt;
    exposureInstruments.add(order.instrumentId);
    if (!Number.isFinite(exposure) || !Number.isFinite(usedMargin)) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
  }
  if (exposureInstruments.size >= policy.maxConcurrentPositions) return deny("CONCURRENT_POSITION_LIMIT");
  if (exposure + notional > policy.maxAggregateExposureUsdt) return deny("AGGREGATE_EXPOSURE_LIMIT");
  if (usedMargin + marginRequired > riskCapitalUsdt) return deny("INSUFFICIENT_LIVE_MARGIN");
  if (!Number.isFinite(rewardRisk) || rewardRisk < policy.minRewardRisk) return deny("REWARD_RISK_TOO_LOW");

  return {
    approved: true,
    reasons: [],
    metrics: {
      notionalUsdt: notional, marginRequiredUsdt: marginRequired,
      modeledLossUsdt: modeledLoss, grossRewardUsdt: grossReward,
      feeReserveUsdt: feeReserve, fundingReserveUsdt: fundingReserve,
      rewardRisk, leverage: p.leverage, marginMode: p.marginMode, riskCapitalUsdt
    }
  };
}
