import test from "node:test";
import assert from "node:assert/strict";
import { validateDemoChildFillEvidence } from "../src/okx-demo-child-fill-evidence.js";

const observedAt = 1800000005000;
const proposal = {
  mode: "demo", product: "SWAP", instrumentId: "BTC-USDT-SWAP",
  direction: "long", clientOrderId: "demoOrder0001",
  algoClientOrderId: "demoProtect0001"
};
const algo = {
  instId: proposal.instrumentId, algoId: "123456789",
  algoClOrdId: proposal.algoClientOrderId, state: "effective",
  cTime: "1800000001000", uTime: "1800000002000",
  ordIdList: ["223456789", "323456789"]
};
const child = (ordId, overrides = {}) => ({
  instId: proposal.instrumentId, ordId, algoId: algo.algoId,
  algoClOrdId: proposal.algoClientOrderId, source: "7",
  side: "sell", posSide: "long", tdMode: "isolated",
  reduceOnly: "true", state: "filled", sz: "0.5", accFillSz: "0.5",
  cTime: "1800000002000", uTime: "1800000003000", ...overrides
});
const fill = (ordId, tradeId, overrides = {}) => ({
  instId: proposal.instrumentId, ordId, side: "sell", posSide: "long",
  tradeId, fillTime: "1800000003000", fillSz: "0.5", fillPx: "52000",
  fee: "-0.01", feeCcy: "USDT", fillPnl: "0.95", ...overrides
});
const validInput = () => ({
  proposal, algoHistory: algo,
  childOrders: [child("223456789"), child("323456789")],
  fillsByOrderId: {
    "223456789": [fill("223456789", "423456789")],
    "323456789": [fill("323456789", "523456789")]
  },
  parentFilledSize: "1", observedAt
});

test("accepts OKX partially_effective algo history state for split TP/SL evidence", () => {
  const input = validInput();
  input.algoHistory = { ...algo, state: "partially_effective" };
  const result = validateDemoChildFillEvidence(input);
  assert.equal(result.verified, true);
  assert.equal(result.childOrderCount, 2);
});

test("validates multiple linked TP/SL child orders and exact fill totals", () => {
  const result = validateDemoChildFillEvidence(validInput());
  assert.equal(result.verified, true);
  assert.equal(result.childOrderCount, 2);
  assert.equal(result.totalExitSize, "1");
  assert.equal(result.remainingContracts, "0");
});

test("supports partial exits with exact decimal arithmetic", () => {
  const input = validInput();
  input.algoHistory = { ...algo, ordIdList: ["223456789"] };
  input.childOrders = [child("223456789", { sz: "0.3", accFillSz: "0.1" })];
  input.fillsByOrderId = {
    "223456789": [fill("223456789", "423456789", { fillSz: "0.1" })]
  };
  const result = validateDemoChildFillEvidence(input);
  assert.equal(result.totalExitSize, "0.1");
  assert.equal(result.remainingContracts, "0.9");
});

test("rejects a child order not linked to the algo ID", () => {
  const input = validInput();
  input.childOrders[0] = child("223456789", { algoId: "999999999" });
  assert.throws(() => validateDemoChildFillEvidence(input), /CHILD_ORDER_LINK_OR_SAFETY_MISMATCH/);
});

test("rejects a child order with the wrong position side, side or margin mode", () => {
  for (const overrides of [{ posSide: "short" }, { side: "buy" }, { tdMode: "cross" }]) {
    const input = validInput();
    input.childOrders[0] = child("223456789", overrides);
    assert.throws(() => validateDemoChildFillEvidence(input), /CHILD_ORDER_LINK_OR_SAFETY_MISMATCH/);
  }
});

test("rejects duplicate trade IDs across split child orders", () => {
  const input = validInput();
  input.fillsByOrderId["323456789"] = [fill("323456789", "423456789")];
  assert.throws(() => validateDemoChildFillEvidence(input), /CHILD_FILL_RECORD_INVALID_OR_DUPLICATE/);
});

test("rejects fill sum that differs from child order accumulated fill size", () => {
  const input = validInput();
  input.fillsByOrderId["223456789"] = [fill("223456789", "423456789", { fillSz: "0.4" })];
  assert.throws(() => validateDemoChildFillEvidence(input), /CHILD_FILL_TOTAL_DOES_NOT_MATCH_ORDER/);
});

test("rejects fills attributed to a different order or instrument", () => {
  for (const overrides of [{ ordId: "999999999" }, { instId: "ETH-USDT-SWAP" }]) {
    const input = validInput();
    input.fillsByOrderId["223456789"] = [fill("223456789", "423456789", overrides)];
    assert.throws(() => validateDemoChildFillEvidence(input), /CHILD_FILL_RECORD_INVALID_OR_DUPLICATE/);
  }
});

test("rejects child exit quantity greater than the parent filled quantity", () => {
  const input = validInput();
  input.algoHistory = { ...algo, ordIdList: ["223456789"] };
  input.childOrders = [child("223456789", { sz: "1.1", accFillSz: "1.1" })];
  input.fillsByOrderId = {
    "223456789": [fill("223456789", "423456789", { fillSz: "1.1" })]
  };
  assert.throws(() => validateDemoChildFillEvidence(input), /CHILD_EXIT_EXCEEDS_PARENT_FILL/);
});

test("accepts an armed effective TP/SL algo before any child order is triggered", () => {
  const input = validInput();
  input.algoHistory = { ...algo, ordIdList: [] };
  input.childOrders = [];
  input.fillsByOrderId = {};
  const result = validateDemoChildFillEvidence(input);
  assert.equal(result.verified, true);
  assert.equal(result.childOrderCount, 0);
  assert.equal(result.totalExitSize, "0");
  assert.equal(result.remainingContracts, "1");
});

test("does not accept an empty child list for a non-effective algo", () => {
  const input = validInput();
  input.algoHistory = { ...algo, state: "canceled", ordIdList: [] };
  input.childOrders = [];
  input.fillsByOrderId = {};
  assert.throws(() => validateDemoChildFillEvidence(input), /CHILD_ALGO_HAS_NO_ORDER_IDS/);
});

test("rejects missing, duplicate and unlisted child order IDs", () => {
  const missing = validInput();
  missing.childOrders.pop();
  assert.throws(() => validateDemoChildFillEvidence(missing), /CHILD_ORDER_EVIDENCE_INCOMPLETE/);
  const duplicate = validInput();
  duplicate.childOrders[1] = child("223456789");
  assert.throws(() => validateDemoChildFillEvidence(duplicate), /CHILD_ORDER_DUPLICATE_OR_INVALID/);
  const extraFill = validInput();
  extraFill.fillsByOrderId["999999999"] = [];
  assert.throws(() => validateDemoChildFillEvidence(extraFill), /UNEXPECTED_CHILD_FILL_ORDER_ID/);
});

test("rejects untrusted algo history and non-terminal child orders", () => {
  const badAlgo = validInput();
  badAlgo.algoHistory = { ...algo, algoClOrdId: "otherAlgo" };
  assert.throws(() => validateDemoChildFillEvidence(badAlgo), /CHILD_ALGO_HISTORY_MISMATCH/);
  const badOrder = validInput();
  badOrder.childOrders[0] = child("223456789", { state: "live" });
  assert.throws(() => validateDemoChildFillEvidence(badOrder), /CHILD_ORDER_LINK_OR_SAFETY_MISMATCH/);
});

test("rejects malformed fill timestamps, negative trade IDs and non-USDT fees", () => {
  for (const overrides of [{ fillTime: "bad" }, { tradeId: "-1" }, { feeCcy: "BTC" }]) {
    const input = validInput();
    input.fillsByOrderId["223456789"] = [fill("223456789", "423456789", overrides)];
    assert.throws(() => validateDemoChildFillEvidence(input), /CHILD_FILL_RECORD_INVALID_OR_DUPLICATE/);
  }
});

test("requires a fresh observation time and positive parent fill size", () => {
  assert.throws(() => validateDemoChildFillEvidence({ ...validInput(), observedAt: 0 }), /INVALID_CHILD_FILL_OBSERVATION_TIME/);
  assert.throws(() => validateDemoChildFillEvidence({ ...validInput(), parentFilledSize: "0" }), /INVALID_PARENT_FILLED_SIZE/);
});
