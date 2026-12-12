const ALLOWED = new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const DECIMAL = /^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/;
function fail(code) { throw new Error(code); }
function parseDecimal(value, code="INVALID_DECIMAL") {
  if (typeof value !== "string" || !DECIMAL.test(value)) fail(code);
  const [whole,fraction=""] = value.split(".");
  return { units:BigInt(whole + fraction), scale:fraction.length };
}
function compareDecimal(a,b) {
  const x=parseDecimal(String(a)), y=parseDecimal(String(b)), scale=Math.max(x.scale,y.scale);
  const left=x.units * (10n ** BigInt(scale-x.scale));
  const right=y.units * (10n ** BigInt(scale-y.scale));
  return left < right ? -1 : left > right ? 1 : 0;
}
function subtractDecimal(a,b) {
  const x=parseDecimal(String(a)), y=parseDecimal(String(b)), scale=Math.max(x.scale,y.scale);
  const left=x.units * (10n ** BigInt(scale-x.scale));
  const right=y.units * (10n ** BigInt(scale-y.scale));
  if (left < right) fail("FILLED_SIZE_EXCEEDS_ORDER_SIZE");
  const units=left-right, base=10n ** BigInt(scale);
  const whole=units/base, fraction=(units%base).toString().padStart(scale,"0").replace(/0+$/,"");
  return fraction ? whole.toString()+"."+fraction : whole.toString();
}
function moneyProduct(values) {
  const parts=values.map(value=>parseDecimal(String(value),"INVALID_NOTIONAL_COMPONENT"));
  const product=parts.reduce((total,part)=>total*part.units,1n);
  const scale=parts.reduce((total,part)=>total+part.scale,0);
  const targetScale=8;
  let units;
  if(scale<=targetScale) units=product*(10n**BigInt(targetScale-scale));
  else {
    const divisor=10n**BigInt(scale-targetScale);
    units=(product + divisor/2n)/divisor;
  }
  if(units>BigInt(Number.MAX_SAFE_INTEGER)) fail("NOTIONAL_OVERFLOW");
  return Number(units)/100000000;
}
function numericMoney(value) {
  if(typeof value!=="number"||!Number.isFinite(value)||value<0) fail("POSITION_NOTIONAL_INVALID");
  return Math.round(value*100000000)/100000000;
}
function trusted(result,source) {
  return result?.mode==="demo" && result.readOnly===true && result.source===source && Array.isArray(result.data);
}
function mapOrderState(state) {
  if(state==="live") return "ACKNOWLEDGED";
  if(state==="partially_filled") return "PARTIALLY_FILLED";
  if(state==="filled") return "FILLED";
  if(state==="canceled"||state==="mmp_canceled") return "CANCELED";
  if(state==="order_failed") return "REJECTED";
  fail("UNKNOWN_EXCHANGE_ORDER_STATE");
}
function protectionMatches(algo,proposal,positionContracts) {
  if(!algo || !["live","effective"].includes(algo.state) ||
      algo.instId!==proposal.instrumentId || algo.algoClOrdId!==proposal.algoClientOrderId ||
      typeof algo.tpTriggerPx!=="string" || typeof algo.slTriggerPx!=="string" ||
      !DECIMAL.test(algo.tpTriggerPx) || !DECIMAL.test(algo.slTriggerPx) ||
      compareDecimal(algo.tpTriggerPx,proposal.tpTriggerPx)!==0 ||
      compareDecimal(algo.slTriggerPx,proposal.slTriggerPx)!==0 ||
      algo.tpTriggerPxType!=="mark" || algo.slTriggerPxType!=="mark" ||
      algo.tpOrdPx!=="-1" || algo.slOrdPx!=="-1" ||
      typeof algo.sz!=="string") return false;
  return compareDecimal(algo.sz,positionContracts)===0;
}

/**
 * Read-only order lifecycle reconciler. It never places, cancels, amends, or
 * hedges orders. Missing/ambiguous observations retain reservations; failures
 * freeze the whole account scope. A flat position after fills is NOT treated
 * as reconciled without independent position-quantity evidence.
 */
export function createOkxDemoOrderReconciler({
  mode, accountClient, getRiskState, ledger, collectEvidence, clock=()=>Date.now(),
  maxSnapshotAgeMs=5000
}={}) {
  if(mode!=="demo") fail("DEMO_MODE_REQUIRED");
  if(!accountClient || !["getOrderByClientId","getAlgoOrderByClientId","getPositionsHistory"].every(k=>typeof accountClient[k]==="function") ||
      typeof getRiskState!=="function" || typeof collectEvidence!=="function" || !ledger ||
      !["getIntent","recordReconciliation","freezeScope","deferReconciliation"].every(k=>typeof ledger[k]==="function") ||
      typeof clock!=="function" || !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs<1) {
    fail("INVALID_DEMO_ORDER_RECONCILER");
  }

  async function reconcileIntent(intentId) {
    if(typeof intentId!=="string"||!intentId.trim()) fail("INVALID_INTENT_ID");
    const intent=await ledger.getIntent(intentId);
    if(!intent || !intent.proposal) fail("INTENT_NOT_FOUND");
    const proposal=intent.proposal;
    if(proposal.mode!=="demo"||proposal.product!=="SWAP"||!ALLOWED.has(proposal.instrumentId)||
        typeof proposal.clientOrderId!=="string"||typeof proposal.algoClientOrderId!=="string"||
        !DECIMAL.test(proposal.contractValue)||!DECIMAL.test(proposal.sz)||!DECIMAL.test(proposal.px)) {
      fail("INVALID_STORED_DEMO_PROPOSAL");
    }
    try {
      const orderResult=await accountClient.getOrderByClientId(proposal.instrumentId,proposal.clientOrderId);
      if(!trusted(orderResult,"OKX_DEMO_PRIVATE_REST")) fail("UNTRUSTED_ORDER_LOOKUP");
      if(orderResult.data.length===0) {
        await ledger.deferReconciliation({intentId,reason:"ORDER_LOOKUP_NOT_FOUND",now:clock(),retryAfterMs:15000});
        return Object.freeze({status:"ORDER_NOT_FOUND_UNRESOLVED",intentId});
      }
      if(orderResult.data.length!==1) fail("AMBIGUOUS_ORDER_LOOKUP");
      const order=orderResult.data[0];
      const orderCreatedAt=Number(order.cTime),orderUpdatedAt=Number(order.uTime);
      if(!Number.isSafeInteger(orderCreatedAt)||!Number.isSafeInteger(orderUpdatedAt)||
          orderCreatedAt<=0||orderUpdatedAt<orderCreatedAt||orderUpdatedAt>clock()) fail("ORDER_TIMESTAMPS_INVALID");
      let baselineSnapshot;
      try {
        baselineSnapshot = typeof intent.risk_snapshot_json === "string"
          ? JSON.parse(intent.risk_snapshot_json) : null;
      } catch { fail("PRE_ENTRY_POSITION_BASELINE_INVALID"); }
      if (!baselineSnapshot || !Number.isSafeInteger(baselineSnapshot.observedAt) ||
          baselineSnapshot.observedAt <= 0 || baselineSnapshot.observedAt > orderCreatedAt ||
          !Array.isArray(baselineSnapshot.openPositions) ||
          baselineSnapshot.openPositions.some(position => position?.instrumentId === proposal.instrumentId)) {
        fail("PRE_ENTRY_FLAT_POSITION_BASELINE_REQUIRED");
      }
      if(order.instId!==proposal.instrumentId||order.clOrdId!==proposal.clientOrderId||
          order.posSide!==(proposal.direction==="long"?"long":"short")||order.reduceOnly!=="false"||
          order.side!==(proposal.direction==="long"?"buy":"sell")||order.tdMode!=="isolated"||order.ordType!=="limit"||
          compareDecimal(order.sz,proposal.sz)!==0||compareDecimal(order.px,proposal.px)!==0||
          (order.attachAlgoClOrdId && order.attachAlgoClOrdId!==proposal.algoClientOrderId)) {
        fail("EXCHANGE_ORDER_DOES_NOT_MATCH_APPROVED_INTENT");
      }
      const state=mapOrderState(order.state);
      const filled=parseDecimal(order.accFillSz,"EXCHANGE_FILL_SIZE_INVALID");
      const total=parseDecimal(order.sz,"EXCHANGE_ORDER_SIZE_INVALID");
      if(filled.units* (10n**BigInt(total.scale)) > total.units*(10n**BigInt(filled.scale))) {
        fail("FILLED_SIZE_EXCEEDS_ORDER_SIZE");
      }
      const filledSize=order.accFillSz;
      const hasFills=compareDecimal(filledSize,"0")>0;
      let averagePrice="0";
      if(hasFills) {
        if(typeof order.avgPx!=="string"||compareDecimal(order.avgPx,"0")<=0) fail("EXCHANGE_AVERAGE_FILL_PRICE_INVALID");
        averagePrice=order.avgPx;
      }
      const cumulativeFilledNotionalUsdt=hasFills
        ? moneyProduct([filledSize,proposal.contractValue,averagePrice]) : 0;
      const terminal=["FILLED","CANCELED","REJECTED"].includes(state);
      const remainingContracts=terminal ? "0" : subtractDecimal(order.sz,filledSize);
      const remainingOrderNotionalUsdt=terminal ? 0 :
        moneyProduct([remainingContracts,proposal.contractValue,proposal.px]);

      const algoResult=await accountClient.getAlgoOrderByClientId(proposal.algoClientOrderId);
      if(!trusted(algoResult,"OKX_DEMO_PRIVATE_REST")||algoResult.data.length>1) fail("UNTRUSTED_ALGO_LOOKUP");
      const executionEvidence=await collectEvidence({proposal,parentOrder:order,hasFills,observedAt:clock()});
      if(!executionEvidence || executionEvidence.verified!==true ||
          executionEvidence.activity?.verified!==true || executionEvidence.activity.historyComplete!==true ||
          executionEvidence.pending?.verified!==true ||
          !DECIMAL.test(executionEvidence.activity.remainingContracts||"") ||
          !DECIMAL.test(executionEvidence.activity.totalExitSize||"")) {
        fail("COMPLETE_INTENT_ACTIVITY_AND_PENDING_EVIDENCE_REQUIRED");
      }
      const riskState=await getRiskState();
      const now=clock();
      if(!riskState||riskState.mode!=="demo"||riskState.readOnly!==true||
          riskState.source!=="OKX_DEMO_RECONCILIATION"||
          !Number.isSafeInteger(riskState.accountSnapshotTimestamp)||
          riskState.accountSnapshotTimestamp>now||
          now-riskState.accountSnapshotTimestamp>maxSnapshotAgeMs||
          !Array.isArray(riskState.openPositions)||!Array.isArray(riskState.positionRisk)) {
        fail("FRESH_RECONCILED_POSITION_STATE_REQUIRED");
      }
      const matchingRisk=riskState.positionRisk.filter(p=>p.instrumentId===proposal.instrumentId);
      const matchingPositions=riskState.openPositions.filter(p=>p.instrumentId===proposal.instrumentId);
      if(matchingRisk.length>1||matchingPositions.length>1) fail("AMBIGUOUS_INSTRUMENT_POSITION");
      const positionRisk=matchingRisk[0]||null;
      const positionNotionalUsdt=matchingPositions.length ? numericMoney(matchingPositions[0].notionalUsdt) : 0;
      if(positionRisk && positionRisk.side!==proposal.direction) fail("POSITION_SIDE_DOES_NOT_MATCH_ORDER");
      const positionContracts=positionRisk ? String(positionRisk.contracts) : "0";
      // Compare the independent position snapshot with parent fills minus
      // every fully attributed TP/SL child exit, never with parent fills alone.
      const expectedRemainingContracts=executionEvidence.activity.remainingContracts;
      if (compareDecimal(positionContracts,expectedRemainingContracts)!==0) {
        fail("POSITION_QUANTITY_MISMATCH");
      }
      const snapshotIncludesOrderUpdate=riskState.accountSnapshotTimestamp>=orderUpdatedAt;
      // The account position is an aggregate, not an order-sized lot. Once a
      // fresh snapshot includes the exchange order update, any positive same-side
      // position is reflected exposure; TP/SL must still match its current size.
      const expectedExposure=compareDecimal(expectedRemainingContracts,"0")>0;
      let positionReconciled=snapshotIncludesOrderUpdate && (expectedExposure
        ? !!positionRisk && positionNotionalUsdt>0 && compareDecimal(positionContracts,"0")>0
        : !positionRisk && positionNotionalUsdt===0);
      // Full exits are attributable only because complete instrument-wide
      // fill history and linked TP/SL child fills were validated above.
      const reconciledFilledNotionalUsdt=positionReconciled ? cumulativeFilledNotionalUsdt : 0;
      const algo=algoResult.data[0]||null;
      const protectionVerified=hasFills && positionReconciled &&
        protectionMatches(algo,proposal,positionContracts);
      const observation={
        verified:true,state,clOrdId:proposal.clientOrderId,observedAt:now,exchangeOrderUpdatedAt:orderUpdatedAt,accountSnapshotAt:riskState.accountSnapshotTimestamp,
        filledSize,cumulativeFilledNotionalUsdt,remainingOrderNotionalUsdt,positionNotionalUsdt,
        expectedRemainingContracts,attributedExitSize:executionEvidence.activity.totalExitSize,
        activityTradeCount:executionEvidence.activity.uniqueTradeCount,
        activityEvidenceVerified:executionEvidence.activity.verified===true,
        activityHistoryComplete:executionEvidence.activity.historyComplete===true,
        pendingEvidenceVerified:executionEvidence.pending.verified===true,
        pendingStandardCount:executionEvidence.pending.standardPendingCount,
        pendingAlgoCount:executionEvidence.pending.algoPendingCount,
        reconciledFilledNotionalUsdt,positionReconciled,protectionVerified,parentTerminal:terminal
      };
      const recorded=await ledger.recordReconciliation({intentId,observation,now});
      const attentionRequired = recorded?.scopeFrozen === true ||
        ["PARTIALLY_FILLED_UNPROTECTED","PROTECTION_FAILED"].includes(recorded?.state);
      return Object.freeze({status:attentionRequired?"ATTENTION_REQUIRED":"RECONCILED",intentId,...recorded,observation:Object.freeze({...observation})});
    } catch (error) {
      await ledger.freezeScope({intentId,reason:"RECONCILIATION_FAILED",now:clock()});
      const code = typeof error?.message === "string" && /^[A-Z0-9_]{1,64}$/.test(error.message)
        ? error.message : "RECONCILIATION_FAILED";
      return Object.freeze({status:"ATTENTION_REQUIRED",intentId,scopeFrozen:true,reason:code});
    }
  }
  return Object.freeze({mode:"demo",readOnly:true,reconcileIntent});
}
