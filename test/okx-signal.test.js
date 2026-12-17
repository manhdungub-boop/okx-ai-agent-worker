import test from "node:test";
import assert from "node:assert/strict";
import { analyzeOkxSpotSignal, analyzeOkxSwapSignal } from "../src/okx-signal.js";

const now = 1_800_000_000_000;
function candles({ count = 60, interval = 300000, closeFn = i => 100 + i * 0.1, lastTs = now - interval } = {}) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const close = closeFn(i);
    const open = close - 0.03;
    rows.push([
      String(lastTs - (count - 1 - i) * interval),
      String(open),
      String(close + 0.2),
      String(open - 0.2),
      String(close),
      "10", "10", "1000", "1"
    ]);
  }
  return { code: "0", data: rows.reverse() };
}

test("analyzes closed OKX Spot candles and returns indicator-only metrics", () => {
  const result = analyzeOkxSpotSignal(candles(), "BTC-USDT", "5m", now);
  assert.equal(result.source, "OKX_PUBLIC_CLOSED_CANDLES");
  assert.equal(result.mode, "indicator_only");
  assert.equal(result.readOnly, true);
  assert.equal(result.ordersSubmitted, false);
  assert.equal(result.candlesUsed, 60);
  assert.ok(result.indicators.ema9 > 0);
  assert.ok(result.indicators.ema21 > 0);
  assert.ok(result.indicators.rsi14 >= 0 && result.indicators.rsi14 <= 100);
  assert.ok(result.indicators.atr14 > 0);
  assert.ok(["WAIT", "BULLISH_SETUP", "BEARISH_RISK", "OVERBOUGHT_RISK", "OVERSOLD_WATCH"].includes(result.signal));
});

test("ignores unconfirmed candles and requires enough closed candles", () => {
  const input = candles({ count: 30 });
  input.data[0][8] = "0";
  assert.throws(() => analyzeOkxSpotSignal(input, "BTC-USDT", "5m", now), /INSUFFICIENT_CLOSED_CANDLES/);
});

test("rejects stale and future candle snapshots", () => {
  assert.throws(() => analyzeOkxSpotSignal(candles({ lastTs: now - 2_000_000 }), "BTC-USDT", "5m", now), /STALE_CANDLE_DATA/);
  assert.throws(() => analyzeOkxSpotSignal(candles({ lastTs: now + 10_000 }), "BTC-USDT", "5m", now), /FUTURE_CANDLE_TIMESTAMP/);
});

test("rejects malformed OHLC values, symbols and candle intervals", () => {
  const malformed = candles();
  malformed.data[0][2] = "-1";
  assert.throws(() => analyzeOkxSpotSignal(malformed, "BTC-USDT", "5m", now), /INVALID_CANDLE_VALUES/);
  assert.throws(() => analyzeOkxSpotSignal(candles(), "BTC-USDT-SWAP", "5m", now), /INVALID_SPOT_INSTRUMENT/);
  assert.throws(() => analyzeOkxSpotSignal(candles(), "BTC-USDT", "7m", now), /INVALID_CANDLE_BAR/);
});


test("ATR(14) includes all 14 true ranges including the oldest range boundary", () => {
  const input = candles({ count: 30, closeFn: () => 100 });
  const ascending = input.data.slice().reverse();
  for (let i = 0; i < ascending.length; i++) {
    const range = i === ascending.length - 14 ? 160 : 20;
    ascending[i][1] = "100";
    ascending[i][2] = String(100 + range / 2);
    ascending[i][3] = String(100 - range / 2);
    ascending[i][4] = "100";
  }
  const result = analyzeOkxSwapSignal({ code: "0", data: ascending }, "BTC-USDT-SWAP", "5m", now);
  assert.equal(result.indicators.atr14, 30);
});