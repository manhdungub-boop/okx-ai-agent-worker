const ALLOWED = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const CLIENT_ID = /^[A-Za-z0-9]{1,32}$/;

function fail(code) { throw new Error(code); }

function decimalParts(value, code) {
  if (typeof value !== "string" || !DECIMAL.test(value)) fail(code);
  const [whole, fraction = ""] = value.split(".");
  if (whole.length > 24 || fraction.length > 18) fail(code);
  return { whole: BigInt(whole), fraction, scale: fraction.length };
}

function scaled(value, scale, code) {
  const parsed = decimalParts(value, code);
  if (parsed.scale > scale) fail(code);
  return parsed.whole * (10n ** BigInt(scale)) +
    BigInt(parsed.fraction.padEnd(scale, "0") || "0");
}

function positiveDecimal(value, code) {
  const parsed = decimalParts(value, code);
  if (parsed.whole === 0n && !/[1-9]/.test(parsed.fraction)) fail(code);
  return parsed;
}

function isMultiple(value, step, code) {
  const v = positiveDecimal(value, code);
  const s = positiveDecimal(step, code);
  const scale = Math.max(v.scale, s.scale);
  return scaled(value, scale, code) % scaled(step, scale, code) === 0n;
}

function compareDecimal(a, b, code) {
  const pa = positiveDecimal(a, code);
  const pb = positiveDecimal(b, code);
  const scale = Math.max(pa.scale, pb.scale);
  const av = scaled(a, scale, code);
  const bv = scaled(b, scale, code);
  return av < bv ? -1 : av > bv ? 1 : 0;
}

function productWithinLimit(values, limit, code) {
  const parts = values.map(value => decimalParts(value, code));
  const product = parts.reduce((total, part) =>
    total * (part.whole * (10n ** BigInt(part.scale)) +
      BigInt(part.fraction.padEnd(part.scale, "0") || "0")), 1n);
  const productScale = parts.reduce((total, part) => total + part.scale, 0);
  const cap = decimalParts(limit, code);
  const capValue = cap.whole * (10n ** BigInt(cap.scale)) +
    BigInt(cap.fraction.padEnd(cap.scale, "0") || "0");
  return product * (10n ** BigInt(cap.scale)) <=
    capValue * (10n ** BigInt(productScale));
}

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freezeDeep(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * Creates a validated request body only. It performs no signing, network call,
 * approval consumption, or exchange submission.
 *
 * Attached TP/SL is verified independently after parent completion. FOK is
 * accepted only with explicit cancel_taker STP and remains opt-in via policy.
 */
export function prepareOkxLiveSwapLimitOrder({
  mode, positionMode, proposal, instrument, maxNotionalUsdt = 25
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (!["net_mode", "long_short_mode"].includes(positionMode)) fail("POSITION_MODE_UNSUPPORTED");
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) fail("PROPOSAL_REQUIRED");
  if (!instrument || typeof instrument !== "object") fail("INSTRUMENT_METADATA_REQUIRED");

  const { instrumentId, direction, contracts, entryPrice, markPrice, stopLossPrice, takeProfitPrice,
    clientOrderId, attachAlgoClientOrderId, marginMode = "isolated", orderType = "limit", stpMode } = proposal;

  if (!ALLOWED.has(instrumentId) || instrument.instrumentId !== instrumentId ||
      instrument.instType !== "SWAP" || instrument.ctType !== "linear" ||
      instrument.ctValCcy !== instrumentId.split("-")[0] ||
      instrument.settleCcy !== "USDT") fail("INSTRUMENT_NOT_ALLOWED_OR_UNTRUSTED");
  if (!["long", "short"].includes(direction)) fail("DIRECTION_INVALID");
  if (marginMode !== "isolated") fail("MARGIN_MODE_NOT_ALLOWED");
  if (!["limit", "fok"].includes(orderType)) fail("ORDER_TYPE_NOT_ALLOWED");
  if ((orderType === "fok" && stpMode !== "cancel_taker") || (orderType === "limit" && stpMode !== undefined)) fail("ORDER_STP_MODE_NOT_ALLOWED");
  if (typeof clientOrderId !== "string" || !CLIENT_ID.test(clientOrderId) ||
      typeof attachAlgoClientOrderId !== "string" || !CLIENT_ID.test(attachAlgoClientOrderId) ||
      attachAlgoClientOrderId === clientOrderId) fail("CLIENT_ORDER_ID_INVALID");

  for (const [value, code] of [
    [contracts, "CONTRACT_SIZE_INVALID"], [entryPrice, "ENTRY_PRICE_INVALID"],
    [markPrice, "MARK_PRICE_INVALID"],
    [stopLossPrice, "STOP_LOSS_INVALID"], [takeProfitPrice, "TAKE_PROFIT_INVALID"],
    [instrument.ctVal, "CONTRACT_VALUE_INVALID"], [instrument.lotSz, "LOT_SIZE_INVALID"],
    [instrument.minSz, "MIN_SIZE_INVALID"], [instrument.tickSz, "TICK_SIZE_INVALID"]
  ]) positiveDecimal(value, code);

  if (compareDecimal(contracts, instrument.minSz, "CONTRACT_SIZE_INVALID") < 0) {
    fail("BELOW_MINIMUM_CONTRACT_SIZE");
  }
  if (!isMultiple(contracts, instrument.lotSz, "CONTRACT_SIZE_INVALID")) fail("CONTRACT_SIZE_STEP_INVALID");
  if (!isMultiple(entryPrice, instrument.tickSz, "ENTRY_PRICE_INVALID") ||
      !isMultiple(stopLossPrice, instrument.tickSz, "STOP_LOSS_INVALID") ||
      !isMultiple(takeProfitPrice, instrument.tickSz, "TAKE_PROFIT_INVALID")) fail("PRICE_TICK_INVALID");

  if (direction === "long") {
    if (!(compareDecimal(stopLossPrice, entryPrice, "STOP_LOSS_INVALID") < 0 &&
          compareDecimal(takeProfitPrice, entryPrice, "TAKE_PROFIT_INVALID") > 0)) {
      fail("LONG_PROTECTIVE_PRICE_ORDER_INVALID");
    }
  } else if (!(compareDecimal(stopLossPrice, entryPrice, "STOP_LOSS_INVALID") > 0 &&
               compareDecimal(takeProfitPrice, entryPrice, "TAKE_PROFIT_INVALID") < 0)) {
    fail("SHORT_PROTECTIVE_PRICE_ORDER_INVALID");
  }

  const exposurePrice = compareDecimal(markPrice, entryPrice, "MARK_PRICE_INVALID") > 0 ? markPrice : entryPrice;
  const maxNotional = typeof maxNotionalUsdt === "number" && Number.isFinite(maxNotionalUsdt)
    ? String(maxNotionalUsdt) : maxNotionalUsdt;
  if (typeof maxNotional !== "string" ||
      !productWithinLimit([contracts, instrument.ctVal, exposurePrice], maxNotional, "NOTIONAL_LIMIT_INVALID")) {
    fail("NOTIONAL_LIMIT_EXCEEDED");
  }
  const notional = Number(contracts) * Number(instrument.ctVal) * Number(exposurePrice);
  if (!Number.isFinite(notional) || notional <= 0) fail("NOTIONAL_LIMIT_EXCEEDED");

  const body = {
    instId: instrumentId,
    tdMode: "isolated",
    clOrdId: clientOrderId,
    side: direction === "long" ? "buy" : "sell",
    ordType: orderType,
    px: entryPrice,
    sz: contracts,
    attachAlgoOrds: [{
      attachAlgoClOrdId: attachAlgoClientOrderId,
      tpTriggerPx: takeProfitPrice,
      tpTriggerPxType: "mark",
      tpOrdPx: "-1",
      slTriggerPx: stopLossPrice,
      slTriggerPxType: "mark",
      slOrdPx: "-1"
    }]
  };
  if (orderType === "fok") body.stpMode = "cancel_taker";
  if (positionMode === "long_short_mode") body.posSide = direction;

  return freezeDeep({
    body,
    checks: {
      mode: "live",
      orderType,
      marginMode: "isolated",
      notionalUsdt: notional,
      notionalPriceSource: exposurePrice === markPrice ? "MARK_OR_GREATER" : "LIMIT_PRICE_OR_GREATER",
      maxNotionalUsdt,
      protectionActivation: "AFTER_PARENT_ORDER_FILLED",
      fokSemantics: orderType === "fok" ? "FULL_FILL_OR_CANCEL_NO_PARTIAL_FILL" : null,
      stpMode: orderType === "fok" ? "cancel_taker" : null,
      submissionAuthorized: false
    }
  });
}
