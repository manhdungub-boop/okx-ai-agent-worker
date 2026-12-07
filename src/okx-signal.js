const SYMBOL = /^[A-Z0-9]{2,20}-[A-Z0-9]{2,20}$/;\nconst SWAP_SYMBOL = /^[A-Z0-9]{2,20}-[A-Z0-9]{2,20}-SWAP$/;
const ALLOWED_BARS = new Set(["1m", "3m", "5m", "15m", "30m", "1H", "2H", "4H", "1D"]);

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

function ema(values, period) {
  const alpha = 2 / (period + 1);
  let result = values[0];
  for (let i = 1; i < values.length; i++) result = values[i] * alpha + result * (1 - alpha);
  return result;
}

function rsi(values, period = 14) {
  let gains = 0;
  let losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function analyzeOkxSpotSignal(payload, instrument, bar = "5m", nowMs = Date.now()) {
  if (typeof instrument !== "string" || !SYMBOL.test(instrument)) throw new Error("INVALID_SPOT_INSTRUMENT");
  if (!ALLOWED_BARS.has(bar)) throw new Error("INVALID_CANDLE_BAR");
  if (!Number.isFinite(nowMs) || nowMs <= 0) throw new Error("INVALID_NOW_TIMESTAMP");
  if (payload?.code !== "0" || !Array.isArray(payload?.data)) throw new Error("OKX_CANDLE_RESPONSE_ERROR");

  const rows = payload.data;
  if (rows.length < 30 || rows.length > 300) throw new Error("INSUFFICIENT_OR_EXCESSIVE_CANDLES");
  const candles = rows.map(row => {
    if (!Array.isArray(row) || row.length < 9) throw new Error("INVALID_CANDLE_ROW");
    const [tsRaw, openRaw, highRaw, lowRaw, closeRaw, volumeRaw, , , confirmRaw] = row;
    const ts = number(tsRaw), open = number(openRaw), high = number(highRaw);
    const low = number(lowRaw), close = number(closeRaw), volume = number(volumeRaw);
    if (![ts, open, high, low, close, volume].every(Number.isFinite) ||
        ts <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0 ||
        high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
      throw new Error("INVALID_CANDLE_VALUES");
    }
    return { ts, open, high, low, close, volume, closed: String(confirmRaw) === "1" };
  }).filter(c => c.closed).sort((a, b) => a.ts - b.ts);

  const unique = candles.filter((c, i) => i === 0 || c.ts !== candles[i - 1].ts);
  if (unique.length < 30) throw new Error("INSUFFICIENT_CLOSED_CANDLES");
  const latest = unique[unique.length - 1];
  if (latest.ts > nowMs + 2000) throw new Error("FUTURE_CANDLE_TIMESTAMP");
  const barMs = ({ "1m":60000, "3m":180000, "5m":300000, "15m":900000, "30m":1800000, "1H":3600000, "2H":7200000, "4H":14400000, "1D":86400000 })[bar];
  if (nowMs - (latest.ts + barMs) > barMs * 3) throw new Error("STALE_CANDLE_DATA");

  const closes = unique.map(c => c.close);
  const fastEma = ema(closes.slice(-Math.max(60, closes.length)), 9);
  const slowEma = ema(closes.slice(-Math.max(60, closes.length)), 21);
  const rsi14 = rsi(closes, 14);
  const recent = unique.slice(-14);
  const trueRanges = recent.slice(1).map((c, i) => Math.max(
    c.high - c.low,
    Math.abs(c.high - recent[i].close),
    Math.abs(c.low - recent[i].close)
  ));
  const atr14 = trueRanges.reduce((a, b) => a + b, 0) / trueRanges.length;
  const previous = unique[unique.length - 2].close;
  const momentumPct = (latest.close / previous - 1) * 100;
  const trend = fastEma > slowEma ? "UP" : fastEma < slowEma ? "DOWN" : "FLAT";

  let signal = "WAIT";
  let rationale = "No clear setup; wait for stronger confirmation.";
  if (trend === "UP" && rsi14 >= 50 && rsi14 <= 68 && momentumPct > 0) {
    signal = "BULLISH_SETUP";
    rationale = "Fast EMA is above slow EMA, RSI confirms positive momentum without an overbought reading.";
  } else if (trend === "DOWN" && rsi14 < 45 && momentumPct < 0) {
    signal = "BEARISH_RISK";
    rationale = "Downward trend and negative momentum; this is a risk alert, not a short instruction.";
  } else if (rsi14 > 75) {
    signal = "OVERBOUGHT_RISK";
    rationale = "RSI is elevated; avoid treating upward momentum as a confirmed entry.";
  } else if (rsi14 < 25) {
    signal = "OVERSOLD_WATCH";
    rationale = "RSI is depressed; oversold conditions do not by themselves confirm a reversal.";
  }

  const round = n => Number(n.toFixed(8));
  return {
    source: "OKX_PUBLIC_CLOSED_CANDLES",
    mode: "indicator_only",
    readOnly: true,
    ordersSubmitted: false,
    instrument,
    bar,
    signal,
    rationale,
    trend,
    indicators: {
      close: round(latest.close),
      ema9: round(fastEma),
      ema21: round(slowEma),
      rsi14: round(rsi14),
      atr14: round(atr14),
      atrPct: round(atr14 / latest.close * 100),
      momentumPct: round(momentumPct)
    },
    candle: { timestamp: latest.ts, ageMs: nowMs - latest.ts, closed: true },
    candlesUsed: unique.length,
    disclaimer: "Indicator alert only, not a prediction or instruction to trade. Does not account for fees, liquidity, execution or individual risk tolerance."
  };
}

/** Spot wrapper preserves the original spot-only symbol contract. */
export function analyzeOkxSpotSignal(payload, instrument, bar = "5m", nowMs = Date.now()) {
  if (typeof instrument !== "string" || !SYMBOL.test(instrument)) throw new Error("INVALID_SPOT_INSTRUMENT");
  return analyzeOkxMarketSignal(payload,instrument,bar,nowMs);
}

/** Futures/SWAP wrapper for the same closed-candle indicator calculation. */
export function analyzeOkxSwapSignal(payload, instrument, bar = "5m", nowMs = Date.now()) {
  if (typeof instrument !== "string" || !SWAP_SYMBOL.test(instrument)) throw new Error("INVALID_SWAP_INSTRUMENT");
  return analyzeOkxMarketSignal(payload,instrument,bar,nowMs);
}
