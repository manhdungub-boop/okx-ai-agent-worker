const DECIMAL = /^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/;
const ID = /^[1-9][0-9]{0,23}$/;
function fail(code) { throw new Error(code); }
function parts(value, code) {
  if (typeof value !== "string" || !DECIMAL.test(value)) fail(code);
  const [whole, fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}
function compare(a, b) {
  const x = parts(a, "INVALID_ACTIVITY_DECIMAL"), y = parts(b, "INVALID_ACTIVITY_DECIMAL");
  const scale = Math.max(x.scale, y.scale);
  const left = x.units * 10n ** BigInt(scale - x.scale);
  const right = y.units * 10n ** BigInt(scale - y.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}
function add(a, b) {
  const x = parts(a, "INVALID_ACTIVITY_DECIMAL"), y = parts(b, "INVALID_ACTIVITY_DECIMAL");
  const scale = Math.max(x.scale, y.scale);
  const units = x.units * 10n ** BigInt(scale - x.scale) + y.units * 10n ** BigInt(scale - y.scale);
  const base = 10n ** BigInt(scale), whole = units / base;
  const fraction = (units % base).toString().padStart(scale, "0").replace(/0+$/, "");
  return fraction ? whole.toString() + "." + fraction : whole.toString();
}
function timestamp(value) { return typeof value === "string" && /^\\d{13}$/.test(value) && Number(value) > 0; }

/**
 * Attribute every fill in a complete, bounded instrument-history snapshot to
 * this intent's parent entry or its already-validated attached TP/SL children.
 * The caller must prove historyComplete=true using pagination through a short
 * terminal page. Any unrelated fill, ADL/liquidation trade ID, duplicate, or
 * quantity mismatch fails closed. This module performs no network or writes.
 */
export function validateDemoIntentActivityEvidence({
  proposal, parentOrder, childEvidence, fills, historyComplete, observedAt
} = {}) {
  if (!proposal || proposal.mode !== "demo" || proposal.product !== "SWAP" ||
      !["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(proposal.instrumentId) ||
      !["long", "short"].includes(proposal.direction) ||
      !parentOrder || parentOrder.instId !== proposal.instrumentId ||
      !ID.test(parentOrder.ordId || "") || !timestamp(String(parentOrder.cTime)) ||
      !timestamp(String(parentOrder.uTime)) || Number(parentOrder.cTime) > Number(parentOrder.uTime) ||
      !DECIMAL.test(parentOrder.accFillSz || "") || !childEvidence?.verified ||
      !Array.isArray(childEvidence.childOrders) || !Array.isArray(fills) ||
      historyComplete !== true || !Number.isSafeInteger(observedAt) || observedAt <= 0) {
    fail("INTENT_ACTIVITY_EVIDENCE_INCOMPLETE");
  }
  if (Number(parentOrder.uTime) > observedAt) fail("PARENT_ORDER_TIME_AFTER_OBSERVATION");
  const allowed = new Map([[parentOrder.ordId, { kind: "parent", expected: parentOrder.accFillSz }]]);
  for (const child of childEvidence.childOrders) {
    if (!child || !ID.test(child.ordId || "") || allowed.has(child.ordId) ||
        !DECIMAL.test(child.filledSize || "")) fail("CHILD_ACTIVITY_EVIDENCE_INVALID");
    allowed.set(child.ordId, { kind: "child", expected: child.filledSize });
  }
  const totals = new Map();
  const tradeIds = new Set();
  for (const fill of fills) {
    if (!fill || fill.instId !== proposal.instrumentId || !ID.test(fill.ordId || "") ||
        !ID.test(fill.tradeId || "") || tradeIds.has(fill.tradeId) ||
        !timestamp(String(fill.fillTime)) || Number(fill.fillTime) < Number(parentOrder.cTime) ||
        Number(fill.fillTime) > observedAt || !DECIMAL.test(fill.fillSz || "") ||
        compare(fill.fillSz, "0") <= 0 || !DECIMAL.test(fill.fillPx || "") ||
        compare(fill.fillPx, "0") <= 0 ||
        !["long", "short"].includes(fill.posSide) || fill.posSide !== proposal.direction ||
        !["buy", "sell"].includes(fill.side)) {
      fail("INSTRUMENT_ACTIVITY_FILL_INVALID");
    }
    const attribution = allowed.get(fill.ordId);
    if (!attribution) fail("UNAPPROVED_INSTRUMENT_ACTIVITY");
    if ((attribution.kind === "parent" && fill.side !== (proposal.direction === "long" ? "buy" : "sell")) ||
        (attribution.kind === "child" && fill.side !== (proposal.direction === "long" ? "sell" : "buy"))) {
      fail("INSTRUMENT_ACTIVITY_SIDE_MISMATCH");
    }
    tradeIds.add(fill.tradeId);
    totals.set(fill.ordId, add(totals.get(fill.ordId) || "0", fill.fillSz));
  }
  for (const [ordId, expected] of allowed) {
    if (compare(totals.get(ordId) || "0", expected.expected) !== 0) {
      fail(expected.kind === "parent" ? "PARENT_FILL_TOTAL_MISMATCH" : "CHILD_FILL_TOTAL_MISMATCH");
    }
  }
  const parentFilledSize = parentOrder.accFillSz;
  const exitSize = childEvidence.totalExitSize;
  if (!DECIMAL.test(exitSize || "") || compare(exitSize, parentFilledSize) > 0 ||
      compare(childEvidence.remainingContracts, "0") < 0) fail("INTENT_ACTIVITY_QUANTITY_INVALID");
  const remainingContracts = (() => {
    const x = parts(parentFilledSize, "PARENT_FILL_SIZE_INVALID");
    const y = parts(exitSize, "CHILD_EXIT_SIZE_INVALID");
    const scale = Math.max(x.scale, y.scale);
    const units = x.units * 10n ** BigInt(scale - x.scale) - y.units * 10n ** BigInt(scale - y.scale);
    if (units < 0n) fail("CHILD_EXIT_EXCEEDS_PARENT_FILL");
    const base = 10n ** BigInt(scale), whole = units / base;
    const fraction = (units % base).toString().padStart(scale, "0").replace(/0+$/, "");
    return fraction ? whole.toString() + "." + fraction : whole.toString();
  })();
  if (compare(remainingContracts, childEvidence.remainingContracts) !== 0) {
    fail("CHILD_EVIDENCE_REMAINING_SIZE_MISMATCH");
  }
  return Object.freeze({
    verified: true, historyComplete: true, uniqueTradeCount: tradeIds.size,
    parentFilledSize, totalExitSize: exitSize, remainingContracts,
    attributedOrderCount: allowed.size, positionReconciled: false
  });
}
