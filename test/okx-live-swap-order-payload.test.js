import test from "node:test";
import assert from "node:assert/strict";
import { prepareOkxLiveSwapLimitOrder } from "../src/okx-live-swap-order-payload.js";

const instrument = {
  instrumentId: "BTC-USDT-SWAP",
  instType: "SWAP",
  ctType: "linear",
  settleCcy: "USDT",
  ctVal: "0.0001",
  ctValCcy: "BTC",
  lotSz: "1",
  minSz: "1",
  tickSz: "0.1"
};
const proposal = {
  instrumentId: "BTC-USDT-SWAP",
  direction: "long",
  contracts: "1",
  entryPrice: "50000.0",
  markPrice: "50000.0",
  stopLossPrice: "49000.0",
  takeProfitPrice: "52000.0",
  clientOrderId: "liveOrder0001",
  attachAlgoClientOrderId: "liveProtect0001"
};
const prepare = (overrides = {}) => prepareOkxLiveSwapLimitOrder({
  mode: "live",
  positionMode: "net_mode",
  proposal: { ...proposal, ...overrides.proposal },
  instrument: { ...instrument, ...overrides.instrument },
  ...overrides.options
});

test("builds immutable Live-only isolated SWAP limit body with attached mark-price TP/SL", () => {
  const result = prepare();
  assert.deepEqual(result.body, {
    instId: "BTC-USDT-SWAP",
    tdMode: "isolated",
    clOrdId: "liveOrder0001",
    side: "buy",
    ordType: "limit",
    px: "50000.0",
    sz: "1",
    attachAlgoOrds: [{
      attachAlgoClOrdId: "liveProtect0001",
      tpTriggerPx: "52000.0",
      tpTriggerPxType: "mark",
      tpOrdPx: "-1",
      slTriggerPx: "49000.0",
      slTriggerPxType: "mark",
      slOrdPx: "-1"
    }]
  });
  assert.equal(result.checks.notionalUsdt, 5);
  assert.equal(result.checks.submissionAuthorized, false);
  assert.equal(result.checks.protectionActivation, "AFTER_PARENT_ORDER_FILLED");
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.body.attachAlgoOrds[0]), true);
});

test("adds explicit position side only in long/short mode and maps short direction", () => {
  const result = prepare({
    proposal: {
      direction: "short", entryPrice: "50000.0",
      stopLossPrice: "51000.0", takeProfitPrice: "48000.0"
    },
    options: { positionMode: "long_short_mode" }
  });
  assert.equal(result.body.side, "sell");
  assert.equal(result.body.posSide, "short");
});

test("rejects Demo mode, unsupported instruments, non-isolated and non-limit orders", () => {
  assert.throws(() => prepare({ options: { mode: "demo" } }), /LIVE_MODE_REQUIRED/);
  assert.throws(() => prepare({ proposal: { instrumentId: "DOGE-USDT-SWAP" } }), /INSTRUMENT_NOT_ALLOWED/);
  assert.throws(() => prepare({ proposal: { marginMode: "cross" } }), /MARGIN_MODE_NOT_ALLOWED/);
  assert.throws(() => prepare({ proposal: { orderType: "market" } }), /ORDER_TYPE_NOT_ALLOWED/);
});

test("rejects invalid decimal syntax, lot step, minimum size and tick size", () => {
  assert.throws(() => prepare({ proposal: { contracts: "1e2" } }), /CONTRACT_SIZE_INVALID/);
  assert.throws(() => prepare({ proposal: { contracts: "1.5" } }), /CONTRACT_SIZE_STEP_INVALID/);
  assert.throws(() => prepare({ proposal: { contracts: "0.5" } }), /BELOW_MINIMUM_CONTRACT_SIZE/);
  assert.throws(() => prepare({ proposal: { entryPrice: "50000.05" } }), /PRICE_TICK_INVALID/);
});

test("rejects invalid protective prices, duplicate algo id and excessive notional", () => {
  assert.throws(() => prepare({ proposal: { stopLossPrice: "50100.0" } }), /LONG_PROTECTIVE_PRICE_ORDER_INVALID/);
  assert.throws(() => prepare({ proposal: { attachAlgoClientOrderId: "liveOrder0001" } }), /CLIENT_ORDER_ID_INVALID/);
  assert.throws(() => prepare({ proposal: { contracts: "10" } }), /NOTIONAL_LIMIT_EXCEEDED/);
});

test("rejects unsupported position mode and untrusted instrument metadata", () => {
  assert.throws(() => prepare({ options: { positionMode: "unknown" } }), /POSITION_MODE_UNSUPPORTED/);
  assert.throws(() => prepare({ instrument: { settleCcy: "USDC" } }), /INSTRUMENT_NOT_ALLOWED/);
});


test("rejects decimal notional infinitesimally above cap without floating-point rounding", () => {
  assert.throws(() => prepare({
    proposal: {
      contracts: "1",
      entryPrice: "25.00000000000000001",
      markPrice: "25.00000000000000001",
      stopLossPrice: "24.00000000000000000",
      takeProfitPrice: "26.00000000000000000"
    },
    instrument: {
      ctVal: "1",
      tickSz: "0.00000000000000001"
    }
  }), /NOTIONAL_LIMIT_EXCEEDED/);
});

test("rejects contract value currency that does not match the base asset", () => {
  assert.throws(() => prepare({ instrument: { ctValCcy: "USDT" } }), /INSTRUMENT_NOT_ALLOWED/);
});


test("uses the higher mark or limit price for conservative linear-SWAP notional", () => {
  assert.throws(() => prepare({
    proposal: { entryPrice: "20000.0", markPrice: "260000.0", stopLossPrice: "19000.0", takeProfitPrice: "22000.0" }
  }), /NOTIONAL_LIMIT_EXCEEDED/);
});


test("builds FOK only with explicit cancel_taker STP and preserves the hard limit price", () => {
  const result = prepare({ proposal: { orderType: "fok", stpMode: "cancel_taker" } });
  assert.equal(result.body.ordType, "fok");
  assert.equal(result.body.stpMode, "cancel_taker");
  assert.equal(result.body.px, "50000.0");
  assert.equal(result.checks.orderType, "fok");
  assert.equal(result.checks.fokSemantics, "FULL_FILL_OR_CANCEL_NO_PARTIAL_FILL");
  assert.equal(result.checks.stpMode, "cancel_taker");
  assert.equal(result.checks.submissionAuthorized, false);
});

test("rejects FOK without cancel_taker STP and rejects STP on ordinary limit orders", () => {
  assert.throws(() => prepare({ proposal: { orderType: "fok" } }), /ORDER_STP_MODE_NOT_ALLOWED/);
  assert.throws(() => prepare({ proposal: { orderType: "fok", stpMode: "cancel_both" } }), /ORDER_STP_MODE_NOT_ALLOWED/);
  assert.throws(() => prepare({ proposal: { stpMode: "cancel_taker" } }), /ORDER_STP_MODE_NOT_ALLOWED/);
});
