import { evaluateLiveFuturesProposal } from "./okx-live-futures-risk-engine.js";
import { prepareOkxLiveSwapLimitOrder } from "./okx-live-swap-order-payload.js";
import { estimateOkxIsolatedUsdtSwapLiquidation } from "./okx-isolated-liquidation-estimator.js";

function fail(code) { throw new Error(code); }
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const decimalNumber = value => {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) fail("INVALID_PROPOSAL_DECIMAL");
  const result = Number(value);
  if (!positive(result)) fail("INVALID_PROPOSAL_DECIMAL");
  return result;
};

/**
 * Builds a risk-approved, immutable Demo order proposal and stores it durably.
 * This service does not approve, sign, submit, or perform exchange network I/O.
 */
export async function createOkxLiveExecutionProposal({
  mode, intentId, accountScopeId, proposal, instrument, positionTiers, riskState, ledger,
  policy, sessionSecret, now = Date.now(), expiresAt,
  maxSnapshotAgeMs = 5000
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (!ledger || typeof ledger.createIntent !== "function") fail("DURABLE_EXECUTION_LEDGER_REQUIRED");
  if (typeof intentId !== "string" || !intentId.trim() ||
      typeof accountScopeId !== "string" || !accountScopeId.trim() ||
      !proposal || typeof proposal !== "object" || !instrument || typeof instrument !== "object" ||
      !positionTiers || positionTiers.mode !== "live" || positionTiers.readOnly !== true ||
      !riskState || riskState.mode !== "live" || riskState.readOnly !== true ||
      riskState.source !== "OKX_LIVE_RECONCILIATION" || riskState.reconciled !== true ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(expiresAt) || expiresAt <= now ||
      !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 1 ||
      !Number.isSafeInteger(riskState.accountSnapshotTimestamp) ||
      riskState.accountSnapshotTimestamp > now || now - riskState.accountSnapshotTimestamp > maxSnapshotAgeMs ||
      !Array.isArray(riskState.openPositions)) fail("TRUSTED_LIVE_RISK_STATE_REQUIRED");

  const contracts = decimalNumber(proposal.contracts);
  const contractValue = decimalNumber(instrument.ctVal);
  const entryPrice = decimalNumber(proposal.entryPrice);
  const markPrice = decimalNumber(proposal.markPrice);
  const stopLossPrice = decimalNumber(proposal.stopLossPrice);
  const takeProfitPrice = decimalNumber(proposal.takeProfitPrice);
  const liquidationEstimate = estimateOkxIsolatedUsdtSwapLiquidation({
    instrumentId:proposal.instrumentId,side:proposal.direction,contracts:proposal.contracts,
    contractValue:instrument.ctVal,entryPrice:proposal.entryPrice,leverage:proposal.leverage,
    marginMode:proposal.marginMode ?? "isolated",positionMode:riskState.positionMode,
    tiers:positionTiers
  });
  const liquidationPrice = liquidationEstimate.estimatedLiquidationPrice;
  const riskProposal = {
    instrumentId: proposal.instrumentId,
    side: proposal.direction,
    orderType: proposal.orderType ?? "limit",
    marginMode: proposal.marginMode ?? "isolated",
    leverage: proposal.leverage,
    contracts, contractValue, entryPrice, markPrice,
    stopLossPrice, takeProfitPrice, liquidationPrice,
    marketDataTimestamp: proposal.marketDataTimestamp
  };
  const risk = evaluateLiveFuturesProposal(riskProposal, riskState, policy, now);
  if (risk.approved !== true) {
    return Object.freeze({ created:false, status:"RISK_REJECTED", risk });
  }

  const built = prepareOkxLiveSwapLimitOrder({
    mode:"live",
    positionMode:riskState.positionMode,
    proposal,
    instrument,
    maxNotionalUsdt:policy.maxPositionNotionalUsdt
  });
  const bodyJson = JSON.stringify(built.body);
  const algo = built.body.attachAlgoOrds[0];
  const immutableProposal = {
    mode:"live", product:"SWAP", accountScopeId,
    instrumentId:proposal.instrumentId,
    direction:proposal.direction, positionMode:riskState.positionMode, posSide:built.body.posSide ?? "net",
    side:riskProposal.side,
    marginMode:"isolated", orderType:proposal.orderType ?? "limit", ...(proposal.orderType === "fok" ? {stpMode:"cancel_taker"} : {}), leverage:proposal.leverage,
    notionalUsdt:built.checks.notionalUsdt, modeledLossUsdt:risk.metrics.modeledLossUsdt, modeledLossUnits:risk.metrics.modeledLossUnits, contractValue:instrument.ctVal,
    clientOrderId:built.body.clOrdId,
    algoClientOrderId:algo.attachAlgoClOrdId,
    sz:built.body.sz, px:built.body.px,
    tpTriggerPx:algo.tpTriggerPx, slTriggerPx:algo.slTriggerPx,
    triggerPxType:"mark",
    entryPrice:proposal.entryPrice, markPrice:proposal.markPrice,
    stopLossPrice:proposal.stopLossPrice, takeProfitPrice:proposal.takeProfitPrice,
    liquidationPrice:String(liquidationPrice),
    liquidationEstimate,
    orderBodyJson:bodyJson,
    marketDataTimestamp:proposal.marketDataTimestamp,
    accountSnapshotTimestamp:riskState.accountSnapshotTimestamp,
    instrumentMetadata:{
      instrumentId:instrument.instrumentId,instType:instrument.instType,ctType:instrument.ctType,
      ctVal:instrument.ctVal,ctValCcy:instrument.ctValCcy,settleCcy:instrument.settleCcy,
      lotSz:instrument.lotSz,minSz:instrument.minSz,tickSz:instrument.tickSz
    }
  };
  const ledgerPolicy = { ...policy, maxSnapshotAgeMs };
  const intent = await ledger.createIntent({
    sessionSecret,
    intentId,
    proposal:immutableProposal,
    riskDecision:{
      approved:true,
      policy:ledgerPolicy,
      snapshot:{
        observedAt:riskState.accountSnapshotTimestamp,
        openPositions:riskState.openPositions
      },
      metrics:risk.metrics
    },
    now,
    expiresAt
  });
  return Object.freeze({
    created:true,
    status:"AWAITING_HUMAN_APPROVAL",
    intent,
    risk,
    payloadChecks:built.checks,
    orderBody:built.body
  });
}
