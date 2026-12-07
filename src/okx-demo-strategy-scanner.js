import { analyzeOkxSwapSignal } from "./okx-signal.js";
import { calculateOkxDemoStrategyIndicators } from "./okx-demo-strategy-backtest.js";

const INSTRUMENTS = Object.freeze(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
function fail(code) { throw new Error(code); }
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Read-only scanner using the exact EMA/Wilder-RSI/ATR calculation and
 * crossover predicate used by the 5m backtest. It never submits orders.
 */
export function createOkxDemoStrategyScanner({
  mode,publicClient,clock=()=>Date.now(),bar="5m",candleLimit=100
}={}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!publicClient || !["getCandles","getMarketSnapshot"].every(k=>typeof publicClient[k]==="function") ||
      typeof clock !== "function" || bar !== "5m" ||
      !Number.isSafeInteger(candleLimit) || candleLimit < 30 || candleLimit > 300) {
    fail("INVALID_DEMO_STRATEGY_SCANNER");
  }

  async function scanInstrument(instrumentId) {
    if (!INSTRUMENTS.includes(instrumentId)) fail("INSTRUMENT_NOT_ALLOWED");
    const [payload,market]=await Promise.all([
      publicClient.getCandles(instrumentId,bar,candleLimit),
      publicClient.getMarketSnapshot(instrumentId)
    ]);
    const now=clock();
    if (!Number.isSafeInteger(now) || now<=0 ||
        payload?.code!=="0" || payload.source!=="OKX_PUBLIC_REST" ||
        payload.authenticated!==false || payload.instrumentId!==instrumentId ||
        payload.bar!==bar || !Array.isArray(payload.data) ||
        market?.source!=="OKX_PUBLIC_REST" || market.authenticated!==false ||
        market.instrumentId!==instrumentId || !positive(market.markPrice) ||
        !Number.isSafeInteger(market.marketDataTimestamp) ||
        market.marketDataTimestamp>now || now-market.marketDataTimestamp>30000) {
      fail("TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED");
    }

    // Retain the established candle validation, closed-bar filtering and freshness checks.
    const base=analyzeOkxSwapSignal(payload,instrumentId,bar,now);
    const candles=payload.data
      .filter(row=>Array.isArray(row)&&String(row[8])==="1")
      .map(row=>({ts:Number(row[0]),open:Number(row[1]),high:Number(row[2]),
        low:Number(row[3]),close:Number(row[4]),volume:Number(row[5])}))
      .sort((a,b)=>a.ts-b.ts)
      .filter((c,i,all)=>i===0||c.ts!==all[i-1].ts);
    if(candles.length<30) fail("INSUFFICIENT_CLOSED_CANDLES");
    const ind=calculateOkxDemoStrategyIndicators(candles);
    const last=candles.length-1,prev=last-1;
    const fast=ind.ema9[last],slow=ind.ema21[last];
    const rsi=ind.rsi14[last],atr=ind.atr14[last];
    const momentumPct=(candles[last].close/candles[prev].close-1)*100;
    const crossedUp=ind.ema9[prev]<=ind.ema21[prev]&&fast>slow;
    let signal="WAIT";
    let rationale="No fresh EMA(9/21) bullish crossover with all entry filters; wait.";
    if(crossedUp&&rsi>=50&&rsi<=68&&momentumPct>0){
      signal="BULLISH_SETUP";
      rationale="Fresh EMA(9/21) bullish crossover confirmed by Wilder RSI(14) and positive closed-candle momentum.";
    }else if(fast<slow&&momentumPct<0){
      signal="BEARISH_RISK";
      rationale="EMA(9) is below EMA(21) with negative momentum; risk alert only, not a short instruction.";
    }else if(rsi>75){
      signal="OVERBOUGHT_RISK";
      rationale="Wilder RSI is elevated; do not treat this as a confirmed entry.";
    }else if(rsi<25){
      signal="OVERSOLD_WATCH";
      rationale="Wilder RSI is depressed; this does not confirm a reversal.";
    }
    const round=n=>Number(n.toFixed(8));
    const aligned=Object.freeze({
      ...base,signal,rationale,
      trend:fast>slow?"UP":fast<slow?"DOWN":"FLAT",
      indicators:Object.freeze({
        close:round(candles[last].close),ema9:round(fast),ema21:round(slow),
        rsi14:round(rsi),atr14:round(atr),atrPct:round(atr/candles[last].close*100),
        momentumPct:round(momentumPct)
      }),
      strategy:"EMA_CROSS_LONG_V1",
      entryCondition:"FRESH_EMA9_CROSS_ABOVE_EMA21_AND_WILDER_RSI_50_68_AND_POSITIVE_MOMENTUM"
    });
    return Object.freeze({
      instrumentId,signal:aligned,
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
      strategy:"EMA_CROSS_LONG_V1",bar,candleLimit,scannedAt:clock(),
      results:Object.freeze(results),
      nextGate:"VALIDATE_LIQUIDATION_ESTIMATE_AND_DEMO_EXECUTION_POLICY"
    });
  }

  return Object.freeze({mode:"demo",readOnly:true,scanInstrument,scanAll});
}
