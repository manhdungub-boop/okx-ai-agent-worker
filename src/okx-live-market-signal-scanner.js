import { analyzeOkxSwapSignal } from "./okx-signal.js";

const INSTRUMENTS = Object.freeze(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
function fail(code) { throw new Error(code); }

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
        !Number.isSafeInteger(market.marketDataTimestamp) ||
        market.marketDataTimestamp > now || now - market.marketDataTimestamp > 30000) {
      fail("TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED");
    }
    const signal = analyzeOkxSwapSignal(candles, instrumentId, bar, now);
    const alert = signal.signal === "BULLISH_SETUP" ? "WATCH_LONG_SETUP" :
      signal.signal === "BEARISH_RISK" ? "DOWNTREND_RISK" :
      signal.signal === "OVERBOUGHT_RISK" ? "OVERBOUGHT_WARNING" :
      signal.signal === "OVERSOLD_WATCH" ? "OVERSOLD_WATCH" : "NO_SETUP";
    return Object.freeze({
      instrumentId, alert, signal,
      market: Object.freeze({
        markPrice: market.markPrice, bidPrice: market.bidPrice, askPrice: market.askPrice,
        fundingRate: market.fundingRate, marketDataTimestamp: market.marketDataTimestamp
      }),
      execution: Object.freeze({
        eligible: false, ordersSubmitted: false,
        reason: "INDICATOR_ALERT_ONLY_NO_VALIDATED_ENTRY_STOP_TARGET_OR_LIVE_RISK_APPROVAL"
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
      nextGate: "VALIDATE_ENTRY_STOP_TARGET_FEES_LIQUIDATION_AND_RECONCILED_LIVE_RISK"
    });
  }
  return Object.freeze({ mode: "live", readOnly: true, scanInstrument, scanAll });
}
