import { analyzeOkxSwapSignal } from "./okx-signal.js";

const INSTRUMENTS = Object.freeze(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
function fail(code) { throw new Error(code); }
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Read-only Demo strategy scanner. It generates indicator signals only; it
 * does not create intents, approve orders, estimate liquidation prices, or
 * call any exchange write endpoint.
 */
export function createOkxDemoStrategyScanner({
  mode,publicClient,clock=()=>Date.now(),bar="5m",candleLimit=100
}={}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!publicClient || !["getCandles","getMarketSnapshot"].every(k=>typeof publicClient[k]==="function") ||
      typeof clock !== "function" || !["1m","3m","5m","15m","30m","1H","2H","4H","1D"].includes(bar) ||
      !Number.isSafeInteger(candleLimit) || candleLimit < 30 || candleLimit > 300) {
    fail("INVALID_DEMO_STRATEGY_SCANNER");
  }

  async function scanInstrument(instrumentId) {
    if (!INSTRUMENTS.includes(instrumentId)) fail("INSTRUMENT_NOT_ALLOWED");
    const [candles,market]=await Promise.all([
      publicClient.getCandles(instrumentId,bar,candleLimit),
      publicClient.getMarketSnapshot(instrumentId)
    ]);
    const now=clock();
    if (!Number.isSafeInteger(now) || now<=0 ||
        candles?.code!=="0" || candles.source!=="OKX_PUBLIC_REST" ||
        candles.authenticated!==false || candles.instrumentId!==instrumentId ||
        candles.bar!==bar || !Array.isArray(candles.data) ||
        market?.source!=="OKX_PUBLIC_REST" || market.authenticated!==false ||
        market.instrumentId!==instrumentId || !positive(market.markPrice) ||
        !Number.isSafeInteger(market.marketDataTimestamp) ||
        market.marketDataTimestamp>now || now-market.marketDataTimestamp>30000) {
      fail("TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED");
    }
    const signal=analyzeOkxSwapSignal(candles,instrumentId,bar,now);
    return Object.freeze({
      instrumentId,signal,
      market:Object.freeze({
        markPrice:market.markPrice,bidPrice:market.bidPrice,askPrice:market.askPrice,
        fundingRate:market.fundingRate,marketDataTimestamp:market.marketDataTimestamp
      })
    });
  }

  async function scanAll() {
    const results=await Promise.all(INSTRUMENTS.map(scanInstrument));
    return Object.freeze({
      mode:"demo",source:"OKX_PUBLIC_READ_ONLY_STRATEGY_SCANNER",
      readOnly:true,ordersSubmitted:false,executionEnabled:false,
      bar,candleLimit,scannedAt:clock(),results:Object.freeze(results),
      nextGate:"VALIDATE_LIQUIDATION_ESTIMATE_AND_DEMO_EXECUTION_POLICY"
    });
  }

  return Object.freeze({mode:"demo",readOnly:true,scanInstrument,scanAll});
}
