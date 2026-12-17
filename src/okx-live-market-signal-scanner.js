import { analyzeOkxSwapSignal } from "./okx-signal.js";

const INSTRUMENTS = Object.freeze(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const PREVIEW_RISK = Object.freeze({
  maxLossPerTradeUsdt: 0.25,
  maxPositionNotionalUsdt: 25,
  minRewardRisk: 1.5,
  roundTripFeeReserveRate: 0.001,
  fundingReserveRate: 0.001
});
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const floorStep = (value, step) => Math.floor((value + Number.EPSILON) / step) * step;
const roundTo = (value, digits) => Number(value.toFixed(Math.min(12, Math.max(0, digits))));
function decimals(step) {
  const text = String(step);
  return text.includes(".") ? text.split(".")[1].length : 0;
}
function fail(code) { throw new Error(code); }

/**
 * Calculate a non-executable long scenario from OKX linear-swap contract specs.
 * Preview-only limits are planning constraints, not execution authorization.
 */
export function buildOkxPreviewLongRiskPlan({ entryPrice, atr14, contractValue, lotSize, minSize, tickSize } = {}) {
  if (![entryPrice, atr14, contractValue, lotSize, minSize, tickSize].every(positive)) {
    return Object.freeze({ status: "BLOCKED", code: "CONTRACT_OR_PRICE_METADATA_INVALID" });
  }
  const priceDigits = decimals(tickSize);
  const sizeDigits = decimals(lotSize);
  const entry = roundTo(Math.ceil(entryPrice / tickSize - 1e-10) * tickSize, priceDigits);
  const stop = roundTo(Math.floor((entry - 1.5 * atr14) / tickSize + 1e-10) * tickSize, priceDigits);
  if (!positive(entry) || !positive(stop) || stop >= entry) {
    return Object.freeze({ status: "BLOCKED", code: "INVALID_ATR_STOP_DISTANCE" });
  }
  const stopRiskPerContract = (entry - stop) * contractValue;
  const reservePerContract = entry * contractValue *
    (PREVIEW_RISK.roundTripFeeReserveRate + PREVIEW_RISK.fundingReserveRate);
  const riskPerContract = stopRiskPerContract + reservePerContract;
  // Size the target against the full modeled loss, including fee/funding reserves.
  const targetDistance = riskPerContract * PREVIEW_RISK.minRewardRisk / contractValue;
  const target = roundTo(Math.ceil((entry + targetDistance) / tickSize - 1e-10) * tickSize, priceDigits);
  const notionalPerContract = entry * contractValue;
  if (![riskPerContract, notionalPerContract].every(positive)) {
    return Object.freeze({ status: "BLOCKED", code: "RISK_ARITHMETIC_INVALID" });
  }
  const riskLimitedSize = PREVIEW_RISK.maxLossPerTradeUsdt / riskPerContract;
  const notionalLimitedSize = PREVIEW_RISK.maxPositionNotionalUsdt / notionalPerContract;
  const size = roundTo(floorStep(Math.min(riskLimitedSize, notionalLimitedSize), lotSize), sizeDigits);
  if (size + Number.EPSILON < minSize) {
    return Object.freeze({
      status: "BLOCKED", code: "MINIMUM_CONTRACT_SIZE_EXCEEDS_PREVIEW_RISK_LIMIT",
      entryPrice: entry, stopLoss: stop, takeProfit: target,
      minimumSize: minSize,
      minimumNotionalUsdt: roundTo(minSize * notionalPerContract, 8),
      minimumEstimatedRiskUsdt: roundTo(minSize * riskPerContract, 8),
      limits: PREVIEW_RISK
    });
  }
  const notional = size * notionalPerContract;
  const estimatedStopLoss = size * stopRiskPerContract;
  const feeAndFundingReserve = size * reservePerContract;
  const estimatedTotalRisk = estimatedStopLoss + feeAndFundingReserve;
  const grossRewardPerContract = (target - entry) * contractValue;
  const rewardRisk = grossRewardPerContract / riskPerContract;
  if (notional > PREVIEW_RISK.maxPositionNotionalUsdt + 1e-8 ||
      estimatedTotalRisk > PREVIEW_RISK.maxLossPerTradeUsdt + 1e-8 ||
      rewardRisk + 1e-8 < PREVIEW_RISK.minRewardRisk) {
    return Object.freeze({ status: "BLOCKED", code: "PREVIEW_RISK_LIMIT_VALIDATION_FAILED" });
  }
  return Object.freeze({
    status: "SCENARIO_ONLY", side: "long", entryType: "limit_reference",
    entryPrice: entry, stopLoss: stop, takeProfit: target,
    contractSize: size, notionalUsdt: roundTo(notional, 8),
    estimatedStopLossUsdt: roundTo(estimatedStopLoss, 8),
    feeAndFundingReserveUsdt: roundTo(feeAndFundingReserve, 8),
    estimatedTotalRiskUsdt: roundTo(estimatedTotalRisk, 8),
    rewardRisk: roundTo(rewardRisk, 4),
    leverageCap: 2, marginMode: "isolated",
    executionEligible: false,
    note: "Preview-only sizing scenario; excludes liquidation-buffer validation, live account reconciliation, actual fee tier, slippage and approval. Not an order instruction."
  });
}

/**
 * Live-account market scanner. It uses public unauthenticated OKX market data
 * only and emits indicator alerts; it cannot access account state or submit orders.
 */
export function createOkxLiveMarketSignalScanner({
  publicClient, clock = () => Date.now(), bar = "5m", candleLimit = 100
} = {}) {
  if (!publicClient ||
      !["getCandles", "getMarketSnapshot"].every(key => typeof publicClient[key] === "function") ||
      typeof clock !== "function" ||
      !["1m", "3m", "5m", "15m", "30m", "1H", "2H", "4H", "1D"].includes(bar) ||
      !Number.isSafeInteger(candleLimit) || candleLimit < 30 || candleLimit > 300) {
    fail("INVALID_LIVE_MARKET_SIGNAL_SCANNER");
  }

  async function scanInstrument(instrumentId) {
    if (!INSTRUMENTS.includes(instrumentId)) fail("INSTRUMENT_NOT_ALLOWED");
    const [candles, market] = await Promise.all([
      publicClient.getCandles(instrumentId, bar, candleLimit),
      publicClient.getMarketSnapshot(instrumentId)
    ]);
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0 ||
        candles?.code !== "0" || candles.source !== "OKX_PUBLIC_REST" ||
        candles.authenticated !== false || candles.instrumentId !== instrumentId ||
        candles.bar !== bar || !Array.isArray(candles.data) ||
        market?.source !== "OKX_PUBLIC_REST" || market.authenticated !== false ||
        market.instrumentId !== instrumentId || !positive(market.markPrice) ||
        !positive(market.bidPrice) || !positive(market.askPrice) ||
        !Number.isSafeInteger(market.marketDataTimestamp) ||
        market.marketDataTimestamp > now || now - market.marketDataTimestamp > 30000) {
      fail("TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED");
    }
    const signal = analyzeOkxSwapSignal(candles, instrumentId, bar, now);
    const riskPlan = signal.signal === "BULLISH_SETUP"
      ? buildOkxPreviewLongRiskPlan({
          entryPrice: market.askPrice, atr14: signal.indicators.atr14,
          contractValue: market.contractValue, lotSize: market.lotSize,
          minSize: market.minSize, tickSize: market.tickSize
        })
      : Object.freeze({ status: "NOT_APPLICABLE", code: "NO_CONFIRMED_BULLISH_SETUP" });
    const alert = signal.signal === "BULLISH_SETUP"
      ? (riskPlan.status === "SCENARIO_ONLY" ? "WATCH_LONG_SETUP" : "RISK_LIMIT_BLOCKED")
      : signal.signal === "BEARISH_RISK" ? "DOWNTREND_RISK"
      : signal.signal === "OVERBOUGHT_RISK" ? "OVERBOUGHT_WARNING"
      : signal.signal === "OVERSOLD_WATCH" ? "OVERSOLD_WATCH" : "NO_SETUP";
    return Object.freeze({
      instrumentId, alert, signal, riskPlan,
      market: Object.freeze({
        markPrice: market.markPrice, lastPrice: market.lastPrice,
        bidPrice: market.bidPrice, askPrice: market.askPrice,
        fundingRate: market.fundingRate, marketDataTimestamp: market.marketDataTimestamp,
        marketDataAgeMs: now - market.marketDataTimestamp,
        contractValue: market.contractValue, contractValueCurrency: market.contractValueCurrency,
        lotSize: market.lotSize, minSize: market.minSize, tickSize: market.tickSize
      }),
      execution: Object.freeze({
        eligible: false, ordersSubmitted: false,
        reason: "PREVIEW_RISK_SCENARIO_ONLY_NO_LIVE_EXECUTION_AUTHORIZATION"
      })
    });
  }

  async function scanAll() {
    const results = await Promise.all(INSTRUMENTS.map(scanInstrument));
    return Object.freeze({
      mode: "live", source: "OKX_PUBLIC_READ_ONLY_MARKET_SCANNER",
      readOnly: true, authenticated: false, ordersSubmitted: false,
      executionEnabled: false, bar, candleLimit, scannedAt: clock(),
      results: Object.freeze(results),
      nextGate: "VERIFY_LIQUIDATION_BUFFER_LIVE_ACCOUNT_RECONCILIATION_FEES_AND_EXPLICIT_TRADE_APPROVAL"
    });
  }
  return Object.freeze({ mode: "live", readOnly: true, scanInstrument, scanAll });
}
