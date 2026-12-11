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

const MONEY_SCALE_DIGITS = 8;
const MAX_MONEY_UNITS = BigInt(Number.MAX_SAFE_INTEGER);
const positive = n => Number.isFinite(n) && n > 0;
const nonNegative = n => Number.isFinite(n) && n >= 0;
// Convert the number's shortest decimal representation without binary-float multiplication.
// Costs round up; limits and available capital round down.
const moneyUnits = (value, roundUp) => {
  if (!nonNegative(value)) return null;
  const match = String(value).match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) return null;
  const fraction = match[2] || "";
  const exponent = Number(match[3] || 0);
  const digits = BigInt((match[1] + fraction).replace(/^0+(?=\d)/, ""));
  const shift = exponent - fraction.length + MONEY_SCALE_DIGITS;
  let units;
  if (shift >= 0) {
    units = digits * (10n ** BigInt(shift));
  } else {
    const divisor = 10n ** BigInt(-shift);
    units = digits / divisor;
    if (roundUp && digits % divisor !== 0n) units += 1n;
  }
  if (units > MAX_MONEY_UNITS) return null;
  return Number(units);
};
const moneyUnitsUp = value => moneyUnits(value, true);
const moneyUnitsDown = value => moneyUnits(value, false);
const decimalFraction = value => {
  if (!nonNegative(value)) return null;
  const match = String(value).match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) return null;
  const fraction = match[2] || "";
  const shift = Number(match[3] || 0) - fraction.length;
  if (!Number.isSafeInteger(shift) || Math.abs(shift) > 1000) return null;
  const digits = BigInt((match[1] + fraction).replace(/^0+(?=\d)/, ""));
  return shift >= 0
    ? { numerator: digits * (10n ** BigInt(shift)), denominator: 1n }
    : { numerator: digits, denominator: 10n ** BigInt(-shift) };
};
const decimalAdd = (a, b) => a && b ? {
  numerator: a.numerator * b.denominator + b.numerator * a.denominator,
  denominator: a.denominator * b.denominator
} : null;
const decimalSubtract = (a, b) => a && b && a.numerator * b.denominator >= b.numerator * a.denominator ? {
  numerator: a.numerator * b.denominator - b.numerator * a.denominator,
  denominator: a.denominator * b.denominator
} : null;
const decimalMultiply = (a, b) => a && b ? {
  numerator: a.numerator * b.numerator,
  denominator: a.denominator * b.denominator
} : null;
const decimalDivide = (a, b) => a && b && b.numerator > 0n ? {
  numerator: a.numerator * b.denominator,
  denominator: a.denominator * b.numerator
} : null;
const decimalNumber = value => {
  if (!value || value.denominator <= 0n) return NaN;
  if (value.numerator === 0n) return 0;
  const numeratorText = value.numerator.toString();
  const denominatorText = value.denominator.toString();
  const numeratorHead = numeratorText.slice(0, 16);
  const denominatorHead = denominatorText.slice(0, 16);
  const numeratorMantissa = Number(numeratorHead) / (10 ** (numeratorHead.length - 1));
  const denominatorMantissa = Number(denominatorHead) / (10 ** (denominatorHead.length - 1));
  const exponent = numeratorText.length - denominatorText.length;
  return (numeratorMantissa / denominatorMantissa) * (10 ** exponent);
};
const decimalMoneyUnits = (value, roundUp) => {
  if (!value || value.numerator < 0n || value.denominator <= 0n) return null;
  const scaled = value.numerator * (10n ** BigInt(MONEY_SCALE_DIGITS));
  let units = scaled / value.denominator;
  if (roundUp && scaled % value.denominator !== 0n) units += 1n;
  if (units > MAX_MONEY_UNITS) return null;
  return Number(units);
};
const decimalMoneyUnitsUp = value => decimalMoneyUnits(value, true);
const decimalMoneyUnitsDown = value => decimalMoneyUnits(value, false);
const meetsRewardRisk = (rewardUnits, lossUnits, minimum) => {
  const threshold = decimalFraction(minimum);
  return threshold !== null && threshold.numerator > 0n &&
    BigInt(rewardUnits) * threshold.denominator >= BigInt(lossUnits) * threshold.numerator;
};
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

  // Build every money metric from exact decimal inputs. No binary-float
  // multiplication, subtraction, or addition is allowed before hard-limit rounding.
  const contracts = decimalFraction(p.contracts);
  const contractValue = decimalFraction(p.contractValue);
  const entryPrice = decimalFraction(p.entryPrice);
  const stopPrice = decimalFraction(p.stopLossPrice);
  const targetPrice = decimalFraction(p.takeProfitPrice);
  const feeRate = decimalFraction(policy.roundTripFeeReserveRate);
  const fundingRate = decimalFraction(policy.fundingReserveRate);
  const stopDistanceExact = isLong
    ? decimalSubtract(entryPrice, stopPrice)
    : decimalSubtract(stopPrice, entryPrice);
  const targetDistanceExact = isLong
    ? decimalSubtract(targetPrice, entryPrice)
    : decimalSubtract(entryPrice, targetPrice);
  const contractNotional = decimalMultiply(contracts, contractValue);
  const notionalExact = decimalMultiply(contractNotional, entryPrice);
  const grossLossExact = decimalMultiply(contractNotional, stopDistanceExact);
  const grossRewardExact = decimalMultiply(contractNotional, targetDistanceExact);
  const feeReserveExact = decimalMultiply(notionalExact, feeRate);
  const fundingReserveExact = decimalMultiply(notionalExact, fundingRate);
  const modeledLossExact = decimalAdd(decimalAdd(grossLossExact, feeReserveExact), fundingReserveExact);
  const marginExact = decimalDivide(notionalExact, decimalFraction(p.leverage));
  if (![notionalExact, grossLossExact, grossRewardExact, modeledLossExact, marginExact]
    .every(value => value && value.numerator > 0n)) return deny("INVALID_RISK_METRICS");
  const notional = decimalNumber(notionalExact);
  const grossLoss = decimalNumber(grossLossExact);
  const grossReward = decimalNumber(grossRewardExact);
  const feeReserve = decimalNumber(feeReserveExact);
  const fundingReserve = decimalNumber(fundingReserveExact);
  const modeledLoss = decimalNumber(modeledLossExact);
  const marginRequired = decimalNumber(marginExact);
  if (![notional, grossLoss, grossReward, feeReserve, fundingReserve, modeledLoss, marginRequired].every(Number.isFinite) ||
      !positive(notional) || !positive(grossLoss) || !positive(grossReward) || !positive(modeledLoss)) {
    return deny("INVALID_RISK_METRICS");
  }
  const notionalUnits = decimalMoneyUnitsUp(notionalExact);
  const modeledLossUnits = decimalMoneyUnitsUp(modeledLossExact);
  const grossRewardUnits = decimalMoneyUnitsDown(grossRewardExact);
  const positionLimitUnits = moneyUnitsDown(policy.maxPositionNotionalUsdt);
  const perTradeLimitUnits = moneyUnitsDown(policy.maxLossPerTradeUsdt);
  const dailyLossUnits = moneyUnitsUp(s.dailyRealizedLossUsdt);
  const weeklyLossUnits = moneyUnitsUp(s.weeklyRealizedLossUsdt);
  const drawdownUnits = moneyUnitsUp(s.strategyDrawdownUsdt);
  const dailyLimitUnits = moneyUnitsDown(policy.dailyLossLimitUsdt);
  const weeklyLimitUnits = moneyUnitsDown(policy.weeklyLossLimitUsdt);
  const drawdownLimitUnits = moneyUnitsDown(policy.maxDrawdownUsdt);
  const marginUnits = decimalMoneyUnitsUp(marginExact);
  if ([notionalUnits, modeledLossUnits, grossRewardUnits, positionLimitUnits, perTradeLimitUnits,
    dailyLossUnits, weeklyLossUnits, drawdownUnits, dailyLimitUnits, weeklyLimitUnits,
    drawdownLimitUnits, marginUnits].some(value => value === null)) return deny("INVALID_RISK_METRICS");
  if (notionalUnits > positionLimitUnits) return deny("POSITION_NOTIONAL_LIMIT");
  if (modeledLossUnits > perTradeLimitUnits) return deny("PER_TRADE_LOSS_LIMIT");
  if (!positive(s.equityUsdt)) return deny("INVALID_LIVE_EQUITY");
  const riskCapitalUsdt = Math.min(s.equityUsdt, policy.capitalUsdt);
  const riskCapitalUnits = moneyUnitsDown(riskCapitalUsdt);
  if (riskCapitalUnits === null) return deny("INVALID_LIVE_EQUITY");
  if (marginUnits > riskCapitalUnits) return deny("INSUFFICIENT_LIVE_MARGIN");

  // Costs and observed losses round up; limits round down before integer comparisons.
  // This deliberately fails closed at and above a hard stop, without float drift.
  const dailyWithProposalUnits = dailyLossUnits + modeledLossUnits;
  const weeklyWithProposalUnits = weeklyLossUnits + modeledLossUnits;
  const drawdownWithProposalUnits = drawdownUnits + modeledLossUnits;
  if (![dailyWithProposalUnits, weeklyWithProposalUnits, drawdownWithProposalUnits].every(Number.isSafeInteger)) {
    return deny("INVALID_RISK_METRICS");
  }
  if (dailyLossUnits >= dailyLimitUnits) return deny("DAILY_LOSS_STOP");
  if (dailyWithProposalUnits >= dailyLimitUnits) return deny("DAILY_LOSS_BUDGET_EXCEEDED");
  if (weeklyLossUnits >= weeklyLimitUnits) return deny("WEEKLY_LOSS_STOP");
  if (weeklyWithProposalUnits >= weeklyLimitUnits) return deny("WEEKLY_LOSS_BUDGET_EXCEEDED");
  if (drawdownUnits >= drawdownLimitUnits) return deny("DRAWDOWN_STOP");
  if (drawdownWithProposalUnits >= drawdownLimitUnits) return deny("DRAWDOWN_BUDGET_EXCEEDED");

  // A missing position snapshot is not equivalent to a verified flat account.
  // Fail closed: only an explicit reconciled array can establish current exposure.
  if (!Array.isArray(s.openPositions)) return deny("INVALID_LIVE_POSITION_STATE");
  if (!Array.isArray(s.openOrders)) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
  const positions = s.openPositions;
  const openOrders = s.openOrders;
  if (openOrders.some(order => !order || typeof order.reduceOnly !== "boolean")) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
  const exposureInstruments = new Set(positions.map(position => position?.instrumentId));
  let exposureUnits = 0, usedMarginUnits = 0;
  for (const position of positions) {
    if (!position || typeof position.instrumentId !== "string" ||
        !positive(position.notionalUsdt) || !positive(position.marginUsdt)) return deny("INVALID_LIVE_POSITION_STATE");
    if (position.instrumentId === p.instrumentId) return deny("DUPLICATE_OPEN_INSTRUMENT");
    const positionNotionalUnits = moneyUnitsUp(position.notionalUsdt);
    const positionMarginUnits = moneyUnitsUp(position.marginUsdt);
    if (positionNotionalUnits === null || positionMarginUnits === null) return deny("INVALID_LIVE_POSITION_STATE");
    exposureUnits += positionNotionalUnits;
    usedMarginUnits += positionMarginUnits;
    if (!Number.isSafeInteger(exposureUnits) || !Number.isSafeInteger(usedMarginUnits)) return deny("INVALID_LIVE_POSITION_STATE");
  }
  for (const order of openOrders) {
    if (order.reduceOnly) continue;
    if (typeof order.instrumentId !== "string" || !positive(order.notionalUsdt) || !positive(order.marginUsdt)) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
    if (order.instrumentId === p.instrumentId) return deny("DUPLICATE_OPEN_INSTRUMENT");
    const orderNotionalUnits = moneyUnitsUp(order.notionalUsdt);
    const orderMarginUnits = moneyUnitsUp(order.marginUsdt);
    if (orderNotionalUnits === null || orderMarginUnits === null) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
    exposureUnits += orderNotionalUnits;
    usedMarginUnits += orderMarginUnits;
    exposureInstruments.add(order.instrumentId);
    if (!Number.isSafeInteger(exposureUnits) || !Number.isSafeInteger(usedMarginUnits)) return deny("INVALID_LIVE_OPEN_ORDER_STATE");
  }
  const aggregateLimitUnits = moneyUnitsDown(policy.maxAggregateExposureUsdt);
  if (aggregateLimitUnits === null) return deny("INVALID_POLICY");
  if (exposureInstruments.size >= policy.maxConcurrentPositions) return deny("CONCURRENT_POSITION_LIMIT");
  if (!Number.isSafeInteger(exposureUnits + notionalUnits) || exposureUnits + notionalUnits > aggregateLimitUnits) return deny("AGGREGATE_EXPOSURE_LIMIT");
  if (!Number.isSafeInteger(usedMarginUnits + marginUnits) || usedMarginUnits + marginUnits > riskCapitalUnits) return deny("INSUFFICIENT_LIVE_MARGIN");
  const rewardRisk = decimalNumber(decimalDivide(grossRewardExact, modeledLossExact));
  if (!Number.isFinite(rewardRisk) || !meetsRewardRisk(grossRewardUnits, modeledLossUnits, policy.minRewardRisk)) return deny("REWARD_RISK_TOO_LOW");

  return {
    approved: true,
    reasons: [],
    metrics: {
      notionalUsdt: notional, marginRequiredUsdt: marginRequired,
      modeledLossUsdt: modeledLoss, modeledLossUnits: String(modeledLossUnits), grossRewardUsdt: grossReward,
      feeReserveUsdt: feeReserve, fundingReserveUsdt: fundingReserve,
      rewardRisk, leverage: p.leverage, marginMode: p.marginMode, riskCapitalUsdt
    }
  };
}
