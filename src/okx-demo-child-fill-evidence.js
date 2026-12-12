const DECIMAL = /^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/;
const SIGNED_DECIMAL = /^-?(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/;
const ID = /^[1-9][0-9]{0,23}$/;

function fail(code) { throw new Error(code); }

function decimal(value, code = "INVALID_DECIMAL") {
  if (typeof value !== "string" || !DECIMAL.test(value)) fail(code);
  const [whole, fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

function addDecimal(a, b) {
  const x = decimal(a), y = decimal(b), scale = Math.max(x.scale, y.scale);
  const units = x.units * 10n ** BigInt(scale - x.scale) +
    y.units * 10n ** BigInt(scale - y.scale);
  const whole = units / 10n ** BigInt(scale);
  const fraction = (units % 10n ** BigInt(scale)).toString().padStart(scale, "0").replace(/0+$/, "");
  return fraction ? whole.toString() + "." + fraction : whole.toString();
}

function compareDecimal(a, b) {
  const x = decimal(a), y = decimal(b), scale = Math.max(x.scale, y.scale);
  const left = x.units * 10n ** BigInt(scale - x.scale);
  const right = y.units * 10n ** BigInt(scale - y.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

function positiveDecimal(value, code) {
  decimal(value, code);
  if (compareDecimal(value, "0") <= 0) fail(code);
}

function timestamp(value) {
  return typeof value === "string" && /^[0-9]{13}$/.test(value) && Number(value) > 0;
}

/**
 * Validate read-only evidence for attached TP/SL child orders.
 * The caller must obtain algoHistory, every order in ordIdList, and a complete
 * fills-history page set for each child. Any incomplete or ambiguous evidence
 * fails closed. This helper performs no exchange requests and no order writes.
 */
export function validateDemoChildFillEvidence({
  proposal, algoHistory, childOrders, fillsByOrderId, parentFilledSize,
  observedAt
} = {}) {
  if (!proposal || proposal.mode !== "demo" || proposal.product !== "SWAP" ||
      !["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(proposal.instrumentId) ||
      !["long", "short"].includes(proposal.direction) ||
      typeof proposal.algoClientOrderId !== "string" ||
      typeof proposal.clientOrderId !== "string") fail("INVALID_CHILD_FILL_PROPOSAL");
  positiveDecimal(parentFilledSize, "INVALID_PARENT_FILLED_SIZE");
  if (!(typeof observedAt === "number" && Number.isSafeInteger(observedAt) && observedAt > 0) && !timestamp(observedAt)) fail("INVALID_CHILD_FILL_OBSERVATION_TIME");
  if (!algoHistory || algoHistory.instId !== proposal.instrumentId ||
      algoHistory.algoClOrdId !== proposal.algoClientOrderId ||
      !ID.test(algoHistory.algoId || "") ||
      !["effective", "partially_effective", "canceled", "order_failed", "partially_failed"].includes(algoHistory.state) ||
      !timestamp(String(algoHistory.cTime)) || !timestamp(String(algoHistory.uTime)) ||
      Number(algoHistory.cTime) > Number(algoHistory.uTime) ||
      Number(algoHistory.uTime) > Number(observedAt) ||
      !Array.isArray(algoHistory.ordIdList) || algoHistory.ordIdList.length > 20) {
    fail("CHILD_ALGO_HISTORY_MISMATCH");
  }
  const ids = algoHistory.ordIdList;
  if (ids.some(id => typeof id !== "string" || !ID.test(id)) ||
      new Set(ids).size !== ids.length) fail("CHILD_ALGO_ORDER_IDS_INVALID");
  if (!Array.isArray(childOrders) || childOrders.length !== ids.length ||
      !fillsByOrderId || typeof fillsByOrderId !== "object" || Array.isArray(fillsByOrderId)) {
    fail("CHILD_ORDER_EVIDENCE_INCOMPLETE");
  }
  // An effective attached TP/SL algo can be armed before either trigger creates
  // child orders. Accept that state only with an empty child list and no fill rows.
  if (ids.length === 0) {
    if (algoHistory.state !== "effective" || childOrders.length !== 0 ||
        Object.keys(fillsByOrderId).length !== 0) fail("CHILD_ALGO_HAS_NO_ORDER_IDS");
    return Object.freeze({
      verified:true,algoId:algoHistory.algoId,algoClOrdId:algoHistory.algoClOrdId,
      childOrderCount:0,totalExitSize:"0",remainingContracts:parentFilledSize,
      childOrders:Object.freeze([])
    });
  }

  const orderById = new Map();
  for (const order of childOrders) {
    if (!order || typeof order.ordId !== "string" || orderById.has(order.ordId)) {
      fail("CHILD_ORDER_DUPLICATE_OR_INVALID");
    }
    orderById.set(order.ordId, order);
  }
  const expectedSide = proposal.direction === "long" ? "sell" : "buy";
  let totalExitSize = "0";
  const seenTradeIds = new Set();
  const childSummaries = [];

  for (const ordId of ids) {
    const order = orderById.get(ordId);
    if (!order || order.instId !== proposal.instrumentId ||
        order.ordId !== ordId || order.algoId !== algoHistory.algoId ||
        order.algoClOrdId !== proposal.algoClientOrderId ||
        order.source !== "7" || order.side !== expectedSide ||
        order.posSide !== proposal.direction || order.tdMode !== "isolated" ||
        !["filled", "canceled", "mmp_canceled"].includes(order.state) ||
        !timestamp(String(order.cTime)) || !timestamp(String(order.uTime)) ||
        Number(order.cTime) < Number(algoHistory.cTime) ||
        Number(order.uTime) > Number(observedAt)) {
      fail("CHILD_ORDER_LINK_OR_SAFETY_MISMATCH");
    }
    positiveDecimal(order.sz, "CHILD_ORDER_SIZE_INVALID");
    decimal(order.accFillSz, "CHILD_ORDER_FILLED_SIZE_INVALID");
    if (compareDecimal(order.accFillSz, order.sz) > 0) fail("CHILD_ORDER_OVERFILLED");
    const fills = fillsByOrderId[ordId];
    if (!Array.isArray(fills)) fail("CHILD_FILL_HISTORY_INCOMPLETE");
    let orderFillSize = "0";
    let orderFillNotional = "0";
    for (const fill of fills) {
      if (!fill || fill.instId !== proposal.instrumentId || fill.ordId !== ordId ||
          fill.side !== expectedSide || fill.posSide !== proposal.direction ||
          typeof fill.tradeId !== "string" || !/^[1-9][0-9]{0,23}$/.test(fill.tradeId) ||
          seenTradeIds.has(fill.tradeId) || !timestamp(String(fill.fillTime)) ||
          Number(fill.fillTime) > Number(observedAt) ||
          typeof fill.fee !== "string" || !SIGNED_DECIMAL.test(fill.fee) ||
          fill.feeCcy !== "USDT" ||
          typeof fill.fillPnl !== "string" || !SIGNED_DECIMAL.test(fill.fillPnl)) {
        fail("CHILD_FILL_RECORD_INVALID_OR_DUPLICATE");
      }
      positiveDecimal(fill.fillSz, "CHILD_FILL_SIZE_INVALID");
      positiveDecimal(fill.fillPx, "CHILD_FILL_PRICE_INVALID");
      seenTradeIds.add(fill.tradeId);
      orderFillSize = addDecimal(orderFillSize, fill.fillSz);
      const size = decimal(fill.fillSz), price = decimal(fill.fillPx);
      const product = size.units * price.units;
      const scale = size.scale + price.scale;
      const whole = product / 10n ** BigInt(scale);
      const fraction = (product % 10n ** BigInt(scale)).toString().padStart(scale, "0").replace(/0+$/, "");
      orderFillNotional = addDecimal(orderFillNotional, fraction ? whole.toString() + "." + fraction : whole.toString());
    }
    if (compareDecimal(orderFillSize, order.accFillSz) !== 0) {
      fail("CHILD_FILL_TOTAL_DOES_NOT_MATCH_ORDER");
    }
    totalExitSize = addDecimal(totalExitSize, orderFillSize);
    childSummaries.push(Object.freeze({ ordId, state: order.state, filledSize: orderFillSize, fillNotional: orderFillNotional }));
  }
  if (Object.keys(fillsByOrderId).some(id => !ids.includes(id))) fail("UNEXPECTED_CHILD_FILL_ORDER_ID");
  if (compareDecimal(totalExitSize, parentFilledSize) > 0) fail("CHILD_EXIT_EXCEEDS_PARENT_FILL");
  const remainingContracts = (() => {
    const x = decimal(parentFilledSize), y = decimal(totalExitSize), scale = Math.max(x.scale, y.scale);
    const units = x.units * 10n ** BigInt(scale - x.scale) - y.units * 10n ** BigInt(scale - y.scale);
    const whole = units / 10n ** BigInt(scale);
    const fraction = (units % 10n ** BigInt(scale)).toString().padStart(scale, "0").replace(/0+$/, "");
    return fraction ? whole.toString() + "." + fraction : whole.toString();
  })();
  return Object.freeze({
    verified: true, algoId: algoHistory.algoId, algoClOrdId: algoHistory.algoClOrdId,
    childOrderCount: ids.length, totalExitSize, remainingContracts,
    childOrders: Object.freeze(childSummaries)
  });
}
