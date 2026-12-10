const ALLOWED = new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const DEFAULT_LIQUIDATION_FEE_RATE = 0.001;

function fail(code) { throw new Error(code); }
function decimal(value, code) {
  if (typeof value !== "string" || !DECIMAL.test(value)) fail(code);
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) fail(code);
  return n;
}

/**
 * Conservative estimate for a USDT-margined linear SWAP in isolated mode.
 * Formula follows OKX's published isolated USDT-margined futures FAQ.
 * Margin balance assumes only the initial margin implied by the verified
 * leverage; no extra margin/top-ups are credited. The fee rate is a reserve,
 * not a claim about the account's negotiated fee tier.
 */
export function estimateOkxIsolatedUsdtSwapLiquidation({
  instrumentId, side, contracts, contractValue, entryPrice, leverage,
  marginMode, positionMode, tiers, feeRate = DEFAULT_LIQUIDATION_FEE_RATE
} = {}) {
  if (!ALLOWED.has(instrumentId) || !["long","short"].includes(side) ||
      marginMode !== "isolated" || !["net_mode","long_short_mode"].includes(positionMode)) {
    fail("LIQUIDATION_ESTIMATE_CONFIGURATION_UNSUPPORTED");
  }
  const size = decimal(String(contracts), "LIQUIDATION_SIZE_INVALID");
  const face = decimal(String(contractValue), "LIQUIDATION_CONTRACT_VALUE_INVALID");
  const entry = decimal(String(entryPrice), "LIQUIDATION_ENTRY_PRICE_INVALID");
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > 125 ||
      typeof feeRate !== "number" || !Number.isFinite(feeRate) || feeRate < 0 || feeRate > 0.01) {
    fail("LIQUIDATION_LEVERAGE_OR_FEE_INVALID");
  }
  if (!tiers || !["demo", "live"].includes(tiers.mode) || tiers.readOnly !== true ||
      tiers.source !== "OKX_PUBLIC_REST" || tiers.authenticated !== false ||
      tiers.instrumentId !== instrumentId || !Array.isArray(tiers.data) || !tiers.data.length) {
    fail("TRUSTED_POSITION_TIERS_REQUIRED");
  }
  const rows = tiers.data.map(row => {
    if (!row || row.uly !== instrumentId.replace(/-SWAP$/, "") ||
        (row.instFamily !== undefined && row.instFamily !== instrumentId.replace(/-SWAP$/, "")) ||
        !/^\d+$/.test(String(row.tier)) ||
        typeof row.minSz !== "string" || !DECIMAL.test(row.minSz) && row.minSz !== "0" ||
        typeof row.maxSz !== "string" || !DECIMAL.test(row.maxSz) ||
        typeof row.mmr !== "string" || !DECIMAL.test(row.mmr) ||
        typeof row.imr !== "string" || !DECIMAL.test(row.imr) ||
        typeof row.maxLever !== "string" || !DECIMAL.test(row.maxLever)) {
      fail("POSITION_TIER_ROW_INVALID");
    }
    const min = Number(row.minSz), max = Number(row.maxSz), mmr = Number(row.mmr);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max <= min ||
        !Number.isFinite(mmr) || mmr <= 0 || mmr >= 1) fail("POSITION_TIER_ROW_INVALID");
    return { tier:Number(row.tier),min,max,mmr,maxLever:Number(row.maxLever) };
  }).sort((a,b)=>a.min-b.min);
  const tierIds = new Set();
  for (let i=0;i<rows.length;i++) {
    if (tierIds.has(rows[i].tier) || (i>0 && rows[i].min < rows[i-1].max)) {
      fail("POSITION_TIER_TABLE_AMBIGUOUS");
    }
    tierIds.add(rows[i].tier);
  }
  const eligible = rows.filter(row => size >= row.min).sort((a,b)=>b.min-a.min);
  if (!eligible.length || size > eligible[0].max) fail("POSITION_TIER_NOT_UNAMBIGUOUS");
  const tier = eligible[0];
  if (leverage > tier.maxLever) fail("POSITION_TIER_LEVERAGE_EXCEEDED");

  const faceQuantity = size * face;
  const notional = faceQuantity * entry;
  const marginBalance = notional / leverage;
  const denominator = side === "long"
    ? faceQuantity * (tier.mmr + feeRate - 1)
    : faceQuantity * (tier.mmr + feeRate + 1);
  const numerator = side === "long"
    ? marginBalance - notional
    : marginBalance + notional;
  const liquidationPrice = numerator / denominator;
  if (![faceQuantity,notional,marginBalance,denominator,numerator,liquidationPrice].every(Number.isFinite) ||
      faceQuantity <= 0 || notional <= 0 || marginBalance <= 0 ||
      denominator === 0 || liquidationPrice <= 0 ||
      (side === "long" && liquidationPrice >= entry) ||
      (side === "short" && liquidationPrice <= entry)) {
    fail("LIQUIDATION_ESTIMATE_INVALID");
  }
  return Object.freeze({
    estimatedLiquidationPrice:liquidationPrice,
    source:"OKX_ISOLATED_USDT_TIER_FORMULA",
    formulaVersion:1,
    tier:tier.tier,
    maintenanceMarginRate:tier.mmr,
    liquidationFeeRateReserve:feeRate,
    leverage,
    marginBalanceUsdt:marginBalance,
    notionalUsdt:notional,
    marginMode:"isolated",
    positionMode
  });
}
