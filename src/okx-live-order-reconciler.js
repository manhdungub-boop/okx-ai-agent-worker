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
function moneyProduct(values,rounding="nearest") {
  const parts=values.map(value=>parseDecimal(String(value),"INVALID_NOTIONAL_COMPONENT"));
  const product=parts.reduce((total,part)=>total*part.units,1n);
  const scale=parts.reduce((total,part)=>total+part.scale,0);
  const targetScale=8;
  let units;
  if(scale<=targetScale) units=product*(10n**BigInt(targetScale-scale));
  else {
    const divisor=10n**BigInt(scale-targetScale);
    units=rounding==="up"?(product+divisor-1n)/divisor:(product+divisor/2n)/divisor;
  }
  if(units>BigInt(Number.MAX_SAFE_INTEGER)) fail("NOTIONAL_OVERFLOW");
  return Number(units)/100000000;
}
function addDecimal(a,b) {
  const x=parseDecimal(a),y=parseDecimal(b),scale=Math.max(x.scale,y.scale);
  const units=x.units*(10n**BigInt(scale-x.scale))+y.units*(10n**BigInt(scale-y.scale));
  const base=10n**BigInt(scale),whole=units/base;
  const fraction=(units%base).toString().padStart(scale,"0").replace(/0+$/,"");
  return fraction?whole.toString()+"."+fraction:whole.toString();
}
async function verifyCumulativeFills({accountClient,order,proposal,now,historyCache,positionSnapshotTimestamp}) {
  const createdAt=Number(order.cTime);
  if(!Number.isSafeInteger(createdAt)||createdAt<=0||createdAt<now-90*24*60*60*1000) fail("ORDER_FILL_HISTORY_OUTSIDE_RETENTION");
  const cache=historyCache||{};
  if(!Array.isArray(cache.rows)) {
    let after,pages=0,complete=false,priorBillId=null,priorTimestamp=null;
    const rows=[],seenBills=new Set(),seenTrades=new Set();
    while(pages<10) {
      const result=await accountClient.getFillsHistory({instId:proposal.instrumentId,after,limit:100});
      if(!trusted(result,"OKX_LIVE_PRIVATE_READ")) fail("UNTRUSTED_ORDER_FILL_HISTORY");
      if(result.data.length>100) fail("ORDER_FILL_HISTORY_PAGE_INVALID");
      if(result.data.length===0) { complete=true; break; }
      let oldestBillId=null,oldestTimestamp=null;
      for(const row of result.data) {
        if(!row||row.instType!=="SWAP"||row.instId!==proposal.instrumentId||
            typeof row.billId!=="string"||!(/^\d{1,24}$/).test(row.billId)||
            typeof row.ts!=="string"||!(/^\d{13}$/).test(row.ts)) fail("ORDER_FILL_HISTORY_ROW_INVALID");
        const bill=BigInt(row.billId),timestamp=Number(row.ts);
        if(seenBills.has(row.billId)||
            (priorBillId!==null&&bill>=priorBillId)||(priorTimestamp!==null&&timestamp>priorTimestamp)) fail("ORDER_FILL_HISTORY_ORDER_INVALID");
        seenBills.add(row.billId);
        priorBillId=bill;priorTimestamp=timestamp;
        oldestBillId=row.billId;oldestTimestamp=timestamp;
        const hasTradeId=typeof row.tradeId==="string"&&row.tradeId.length>0;
        if(row.tradeId!==undefined&&row.tradeId!==""&&!hasTradeId) fail("ORDER_FILL_HISTORY_ROW_INVALID");
        if(hasTradeId) {
          if(seenTrades.has(row.tradeId)) fail("ORDER_FILL_HISTORY_ORDER_INVALID");
          seenTrades.add(row.tradeId);
        }
        rows.push(row);
      }
      pages++;
      if(oldestTimestamp<createdAt||result.data.length<100) { complete=true; break; }
      if(!oldestBillId) fail("ORDER_FILL_HISTORY_CURSOR_MISSING");
      after=oldestBillId;
    }
    if(!complete) fail("ORDER_FILL_HISTORY_INCOMPLETE");
    cache.rows=rows;
    cache.pages=pages;
    cache.coverageStart=createdAt;
  }
  if(!Number.isSafeInteger(cache.coverageStart)||cache.coverageStart>createdAt) fail("ORDER_FILL_HISTORY_COVERAGE_INCOMPLETE");
  let total="0";
  let latestParentFillTimestamp=0;
  let parentFillAfterSnapshot=false;
  const relatedFills=[];
  for(const row of cache.rows) {
    const timestamp=Number(row.ts);
    if(timestamp<createdAt) {
      if(typeof row.ordId==="string"&&row.ordId===order.ordId) fail("ORDER_FILL_HISTORY_IDENTITY_MISMATCH");
      if(row.clOrdId!==undefined&&row.clOrdId!==""&&typeof row.clOrdId!=="string") fail("ORDER_FILL_HISTORY_ROW_INVALID");
      if(typeof row.clOrdId==="string"&&row.clOrdId===(order.clOrdId||proposal.clientOrderId)) fail("ORDER_FILL_HISTORY_IDENTITY_MISMATCH");
      if(row.ordId!==undefined&&row.ordId!==""&&
          (typeof row.ordId!=="string"||!(/^\d{1,24}$/).test(row.ordId))) fail("ORDER_FILL_HISTORY_ROW_INVALID");
      continue;
    }
    const hasTradeId=typeof row.tradeId==="string"&&row.tradeId.length>0;
    if(!hasTradeId||
        typeof row.ordId!=="string"||!(/^\d{1,24}$/).test(row.ordId)||
        !DECIMAL.test(row.fillSz)||compareDecimal(row.fillSz,"0")<=0||
        !DECIMAL.test(row.fillPx)||compareDecimal(row.fillPx,"0")<=0||
        !["buy","sell"].includes(row.side)||!["long","short","net"].includes(row.posSide)) fail("ORDER_FILL_HISTORY_ROW_INVALID");
    if(row.posSide===order.posSide&&row.ordId!==order.ordId) {
      if(Number.isSafeInteger(positionSnapshotTimestamp)&&timestamp>=positionSnapshotTimestamp) fail("POSITION_SNAPSHOT_PRECEDES_FILL_HISTORY");
      relatedFills.push(Object.freeze({ordId:row.ordId,tradeId:row.tradeId,side:row.side,posSide:row.posSide,timestamp}));
    }
    if(row.ordId===order.ordId) {
      if(row.side!==order.side||row.posSide!==order.posSide||
          (row.clOrdId!==undefined&&row.clOrdId!==(order.clOrdId||proposal.clientOrderId))) fail("ORDER_FILL_HISTORY_IDENTITY_MISMATCH");
      total=addDecimal(total,row.fillSz);
      latestParentFillTimestamp=Math.max(latestParentFillTimestamp,timestamp);
      if(timestamp>now||(Number.isSafeInteger(positionSnapshotTimestamp)&&timestamp>=positionSnapshotTimestamp)) {
        // Finish summing every identity-valid fill before reporting the race.
        // The refreshed order can then be compared with the complete history total.
        parentFillAfterSnapshot=true;
      }
    }
  }
  if(parentFillAfterSnapshot) {
    const error=new Error("ORDER_FILL_HISTORY_FROM_FUTURE");
    error.historyFilledSize=total;
    error.historyLatestFillTimestamp=latestParentFillTimestamp;
    throw error;
  }
  if(compareDecimal(total,order.accFillSz)!==0) {
    const error=new Error("ORDER_FILL_TOTAL_MISMATCH");
    error.historyFilledSize=total;
    error.historyLatestFillTimestamp=latestParentFillTimestamp;
    throw error;
  }
  return Object.freeze({verified:true,filledSize:total,pages:cache.pages,relatedFills:Object.freeze(relatedFills)});
}


function ocoTermsMatch(algo,proposal,parentOrder) {
  const expectedPosSide=proposal.positionMode==="long_short_mode"?proposal.direction:
    proposal.positionMode==="net_mode"?"net":null;
  const expectedSide=proposal.direction==="long"?"sell":
    proposal.direction==="short"?"buy":null;
  return !!algo && !!expectedPosSide && !!expectedSide &&
    algo.instType==="SWAP" && algo.instId===proposal.instrumentId && algo.ordType==="oco" &&
    algo.algoClOrdId===proposal.algoClientOrderId && algo.tdMode==="isolated" &&
    algo.posSide===expectedPosSide && algo.side===expectedSide &&
    typeof algo.tpTriggerPx==="string" && typeof algo.slTriggerPx==="string" &&
    DECIMAL.test(algo.tpTriggerPx) && DECIMAL.test(algo.slTriggerPx) &&
    compareDecimal(algo.tpTriggerPx,proposal.tpTriggerPx)===0 &&
    compareDecimal(algo.slTriggerPx,proposal.slTriggerPx)===0 &&
    algo.tpTriggerPxType==="mark" && algo.slTriggerPxType==="mark" &&
    algo.tpOrdPx==="-1" && algo.slOrdPx==="-1" &&
    (algo.tpOrdKind===undefined || algo.tpOrdKind==="condition") &&
    (algo.slOrdKind===undefined || algo.slOrdKind==="condition") &&
    typeof algo.sz==="string" && compareDecimal(algo.sz,proposal.sz)===0 &&
    parentOrder.side===(proposal.direction==="long"?"buy":"sell");
}

async function verifyOcoChildOrders({accountClient,algo,proposal,parentOrder,parentFilledSize,now,historyCache,positionSnapshotTimestamp}) {
  if (!algo || algo.state !== "effective" || !["tp","sl"].includes(algo.actualSide)) {
    fail("OCO_CHILD_LIST_INVALID");
  }
  if (!ocoTermsMatch(algo,proposal,parentOrder)) fail("OCO_TERMS_MISMATCH");
  const algoCreatedAt=Number(algo.cTime),algoUpdatedAt=Number(algo.uTime);
  if(!Number.isSafeInteger(algoCreatedAt)||algoCreatedAt<=0||
      !Number.isSafeInteger(algoUpdatedAt)||algoUpdatedAt<algoCreatedAt||algoUpdatedAt>now) {
    fail("OCO_ALGO_TIMESTAMP_INVALID");
  }
  if (!Array.isArray(algo.ordIdList) || algo.ordIdList.length === 0 || algo.ordIdList.length > 20) {
    fail("OCO_CHILD_LIST_INVALID");
  }
  const ids=algo.ordIdList;
  if(ids.some(id=>typeof id!=="string"||!/^\d{1,24}$/.test(id)) || new Set(ids).size!==ids.length) {
    fail("OCO_CHILD_LIST_INVALID");
  }
  let totalChildFilled="0", activeRemaining="0", latestChildUpdate=0;
  const children=[];
  for(const ordId of ids) {
    const result=await accountClient.getOrderById(proposal.instrumentId,ordId);
    if(!trusted(result,"OKX_LIVE_PRIVATE_READ")||result.data.length!==1) fail("OCO_CHILD_LOOKUP_UNRESOLVED");
    const child=result.data[0];
    const createdAt=Number(child?.cTime),updatedAt=Number(child?.uTime);
    if(!child||child.ordId!==ordId||child.instId!==proposal.instrumentId||
        child.source!=="7"||child.algoClOrdId!==proposal.algoClientOrderId||
        (algo.algoId!==undefined&&child.algoId!==algo.algoId)||
        child.side!==(parentOrder.side==="buy"?"sell":"buy")||
        child.posSide!==parentOrder.posSide||child.tdMode!=="isolated"||
        child.ordType!=="market"||child.isTpLimit==="true"||
        typeof child.clOrdId!=="string"||!/^[A-Za-z0-9]{1,32}$/.test(child.clOrdId)||
        !["live","partially_filled","filled","canceled","mmp_canceled","order_failed"].includes(child.state)||
        !DECIMAL.test(child.sz)||compareDecimal(child.sz,"0")<=0||
        !DECIMAL.test(child.accFillSz)||compareDecimal(child.accFillSz,child.sz)>0||
        !Number.isSafeInteger(createdAt)||!Number.isSafeInteger(updatedAt)||
        createdAt<Number(parentOrder.cTime)||updatedAt<createdAt||updatedAt>now) {
      fail("OCO_CHILD_IDENTITY_INVALID");
    }
    const childFillComparison=compareDecimal(child.accFillSz,child.sz);
    if((child.state==="live"&&compareDecimal(child.accFillSz,"0")!==0)||
        (child.state==="partially_filled"&&(compareDecimal(child.accFillSz,"0")<=0||childFillComparison>=0))||
        (child.state==="filled"&&childFillComparison!==0)||
        (child.state==="order_failed"&&compareDecimal(child.accFillSz,"0")>0)||
        ((child.state==="canceled"||child.state==="mmp_canceled")&&childFillComparison===0)) {
      fail("OCO_CHILD_STATE_FILL_MISMATCH");
    }
    const history=await verifyCumulativeFills({accountClient,order:child,proposal,now,historyCache,positionSnapshotTimestamp});
    if(compareDecimal(history.filledSize,child.accFillSz)!==0) fail("OCO_CHILD_FILL_TOTAL_MISMATCH");
    totalChildFilled=addDecimal(totalChildFilled,history.filledSize);
    latestChildUpdate=Math.max(latestChildUpdate,updatedAt);
    if(child.state==="live"||child.state==="partially_filled") {
      activeRemaining=addDecimal(activeRemaining,subtractDecimal(child.sz,child.accFillSz));
    }
    children.push(Object.freeze({ordId,clOrdId:child.clOrdId,createdAt, state:child.state,sz:child.sz,accFillSz:child.accFillSz,
      remainingSize:subtractDecimal(child.sz,child.accFillSz),updatedAt}));
  }
  if(compareDecimal(totalChildFilled,parentFilledSize)>0) fail("OCO_CHILD_FILL_EXCEEDS_PARENT");
  const residual=subtractDecimal(parentFilledSize,totalChildFilled);
  if(compareDecimal(residual,"0")>0 && compareDecimal(activeRemaining,residual)!==0) {
    fail("OCO_CHILD_RESIDUAL_NOT_PROTECTED");
  }
  if(compareDecimal(residual,"0")===0 && compareDecimal(activeRemaining,"0")!==0) {
    fail("OCO_CHILD_REMAINS_ACTIVE_AFTER_FLAT");
  }
  return Object.freeze({verified:true,actualSide:algo.actualSide,algoCreatedAt,algoUpdatedAt,
    childFilledSize:totalChildFilled,residualContracts:residual,activeRemaining,latestChildUpdate,
    children:Object.freeze(children)});
}


async function recheckOcoChildrenBeforeCommit({accountClient,ocoChildren,algo,proposal,parentOrder,riskSnapshotTimestamp,now}) {
  for(const expected of ocoChildren.children) {
    const result=await accountClient.getOrderById(proposal.instrumentId,expected.ordId);
    if(!trusted(result,"OKX_LIVE_PRIVATE_READ")||result.data.length!==1) {
      fail("OCO_CHILD_FINAL_LOOKUP_UNRESOLVED");
    }
    const child=result.data[0];
    const createdAt=Number(child?.cTime),updatedAt=Number(child?.uTime);
    if(updatedAt>=riskSnapshotTimestamp) fail("OCO_CHILD_SNAPSHOT_ORDER_UNPROVEN");
    if(!child||child.ordId!==expected.ordId||child.instId!==proposal.instrumentId||
        child.clOrdId!==expected.clOrdId||child.source!=="7"||
        child.algoClOrdId!==proposal.algoClientOrderId||
        child.side!==(parentOrder.side==="buy"?"sell":"buy")||
        child.posSide!==parentOrder.posSide||child.tdMode!=="isolated"||
        child.ordType!=="market"||child.isTpLimit==="true"||
        createdAt!==expected.createdAt||updatedAt!==expected.updatedAt||updatedAt>now||
        child.state!==expected.state||child.sz!==expected.sz||child.accFillSz!==expected.accFillSz) {
      fail("OCO_CHILD_CHANGED_DURING_RECONCILIATION");
    }
  }
  // Re-read the parent algo after the child reads: its TP/SL terms or child list
  // may have been amended while the first child observations were collected.
  const algoResult=await accountClient.getAlgoOrderByClientId(proposal.algoClientOrderId);
  if(!trusted(algoResult,"OKX_LIVE_PRIVATE_READ")||algoResult.data.length!==1) {
    fail("OCO_PARENT_FINAL_LOOKUP_UNRESOLVED");
  }
  const currentAlgo=algoResult.data[0];
  const createdAt=Number(currentAlgo?.cTime),updatedAt=Number(currentAlgo?.uTime);
  if(updatedAt>=riskSnapshotTimestamp) fail("OCO_PARENT_SNAPSHOT_ORDER_UNPROVEN");
  const expectedChildIds=ocoChildren.children.map(child=>child.ordId);
  const currentChildIds=Array.isArray(currentAlgo?.ordIdList)?currentAlgo.ordIdList:[];
  if(!currentAlgo||currentAlgo.state!=="effective"||
      currentAlgo.actualSide!==ocoChildren.actualSide||
      currentAlgo.algoClOrdId!==proposal.algoClientOrderId||
      (algo.algoId!==undefined&&currentAlgo.algoId!==algo.algoId)||
      createdAt!==ocoChildren.algoCreatedAt||updatedAt!==ocoChildren.algoUpdatedAt||
      !ocoTermsMatch(currentAlgo,proposal,parentOrder)||
      currentChildIds.length!==expectedChildIds.length||
      new Set(currentChildIds).size!==expectedChildIds.length||
      expectedChildIds.some(id=>!currentChildIds.includes(id))) {
    fail("OCO_PARENT_CHANGED_DURING_RECONCILIATION");
  }
}

function numericMoney(value) {
  if(typeof value!=="number"||!Number.isFinite(value)||value<0) fail("POSITION_NOTIONAL_INVALID");
  return Math.round(value*100000000)/100000000;
}
function trusted(result,source) {
  return result?.mode==="live" && result.readOnly===true && result.source===source && Array.isArray(result.data);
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
  // An OCO in "effective" has already triggered one leg. Its spawned child
  // does not prove the opposite TP/SL leg is still protecting residual exposure.
  // Only a still-live attached OCO can attest ongoing protection.
  const expectedPosSide=proposal.positionMode==="long_short_mode"?proposal.direction:
    proposal.positionMode==="net_mode"?"net":null;
  const expectedSide=proposal.direction==="long"?"sell":
    proposal.direction==="short"?"buy":null;
  if(!expectedPosSide || !expectedSide || !algo || algo.state!=="live" ||
      (algo.ordIdList!==undefined && (!Array.isArray(algo.ordIdList) || algo.ordIdList.length!==0)) ||
      algo.instType!=="SWAP" || algo.instId!==proposal.instrumentId || algo.ordType!=="oco" ||
      algo.algoClOrdId!==proposal.algoClientOrderId || algo.tdMode!=="isolated" ||
      algo.posSide!==expectedPosSide || algo.side!==expectedSide ||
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
 * Re-read a still-live attached OCO immediately before committing protection
 * evidence. The original algo snapshot predates the fill-history scan and may
 * no longer describe the protection attached to the current position.
 */
async function recheckLiveOcoProtectionBeforeCommit({
  accountClient, initialAlgo, proposal, positionContracts,
  riskSnapshotTimestamp, now
}) {
  const result=await accountClient.getAlgoOrderByClientId(proposal.algoClientOrderId);
  if(!trusted(result,"OKX_LIVE_PRIVATE_READ")||result.data.length!==1) {
    fail("OCO_PROTECTION_REFRESH_UNRESOLVED");
  }
  const current=result.data[0];
  const initialCreatedAt=Number(initialAlgo?.cTime);
  const initialUpdatedAt=Number(initialAlgo?.uTime);
  const createdAt=Number(current?.cTime);
  const updatedAt=Number(current?.uTime);
  if(!current || !Number.isSafeInteger(initialCreatedAt)||initialCreatedAt<=0||
      !Number.isSafeInteger(initialUpdatedAt)||initialUpdatedAt<initialCreatedAt||
      !Number.isSafeInteger(createdAt)||createdAt!==initialCreatedAt||
      !Number.isSafeInteger(updatedAt)||updatedAt<initialUpdatedAt||
      updatedAt>=riskSnapshotTimestamp||updatedAt>now||
      (initialAlgo?.algoId!==undefined&&current.algoId!==initialAlgo.algoId)||
      !protectionMatches(current,proposal,positionContracts)) {
    fail("OCO_PROTECTION_CHANGED_DURING_RECONCILIATION");
  }
  return Object.freeze({updatedAt});
}

/**
 * Read-only order lifecycle reconciler. It never places, cancels, amends, or
 * hedges orders. Missing/ambiguous observations retain reservations; failures
 * freeze the whole account scope. A flat position after fills is NOT treated
 * as reconciled without independent position-quantity evidence.
 */
export function createOkxLiveOrderReconciler({
  mode, accountClient, getRiskState, ledger, clock=()=>Date.now(),
  maxSnapshotAgeMs=5000
}={}) {
  if(mode!=="live") fail("LIVE_MODE_REQUIRED");
  if(!accountClient || !["getOrderByClientId","getAlgoOrderByClientId","getOrderById","getFillsHistory"].every(k=>typeof accountClient[k]==="function") ||
      typeof getRiskState!=="function" || !ledger ||
      !["getIntent","recordReconciliation","freezeScope","deferReconciliation"].every(k=>typeof ledger[k]==="function") ||
      typeof clock!=="function" || !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs<1) {
    fail("INVALID_LIVE_ORDER_RECONCILER");
  }

  async function reconcileIntent(intentId) {
    if(typeof intentId!=="string"||!intentId.trim()) fail("INVALID_INTENT_ID");
    const intent=await ledger.getIntent(intentId);
    if(!intent || !intent.proposal) fail("INTENT_NOT_FOUND");
    const proposal=intent.proposal;
    if(proposal.mode!=="live"||proposal.product!=="SWAP"||!ALLOWED.has(proposal.instrumentId)||
        typeof proposal.clientOrderId!=="string"||typeof proposal.algoClientOrderId!=="string"||
        !DECIMAL.test(proposal.contractValue)||!DECIMAL.test(proposal.sz)||!DECIMAL.test(proposal.px)) {
      fail("INVALID_STORED_LIVE_PROPOSAL");
    }
    try {
      let orderResult;
      try {
        orderResult=await accountClient.getOrderByClientId(proposal.instrumentId,proposal.clientOrderId);
      } catch(error) {
        // OKX 51603 confirms the parent order is absent. Defer and retry rather
        // than freezing the whole account for a transiently unavailable order.
        if(error instanceof Error && error.message==="OKX_LIVE_API_ERROR_51603") {
          await ledger.deferReconciliation({intentId,reason:"PARENT_ORDER_NOT_FOUND",now:clock(),retryAfterMs:15000});
          return Object.freeze({status:"ORDER_NOT_FOUND_UNRESOLVED",intentId});
        }
        throw error;
      }
      if(!trusted(orderResult,"OKX_LIVE_PRIVATE_READ")) fail("UNTRUSTED_ORDER_LOOKUP");
      if(orderResult.data.length===0) {
        await ledger.deferReconciliation({intentId,reason:"ORDER_LOOKUP_NOT_FOUND",now:clock(),retryAfterMs:15000});
        return Object.freeze({status:"ORDER_NOT_FOUND_UNRESOLVED",intentId});
      }
      if(orderResult.data.length!==1) fail("AMBIGUOUS_ORDER_LOOKUP");
      const order=orderResult.data[0];
      const orderCreatedAt=Number(order.cTime),orderUpdatedAt=Number(order.uTime);
      if(!Number.isSafeInteger(orderCreatedAt)||!Number.isSafeInteger(orderUpdatedAt)||
          orderCreatedAt<=0||orderUpdatedAt<orderCreatedAt||orderUpdatedAt>clock()) fail("ORDER_TIMESTAMPS_INVALID");
      const expectedPosSide=proposal.positionMode==="long_short_mode"?proposal.direction:
        proposal.positionMode==="net_mode"?"net":null;
      if(!expectedPosSide||order.posSide!==expectedPosSide) fail("EXCHANGE_ORDER_POSITION_SIDE_MISMATCH");
      if(order.attachAlgoClOrdId!==proposal.algoClientOrderId) fail("EXCHANGE_ORDER_PROTECTION_LINK_MISMATCH");
      if(order.instId!==proposal.instrumentId||order.clOrdId!==proposal.clientOrderId||
          order.side!==(proposal.direction==="long"?"buy":"sell")||order.tdMode!=="isolated"||order.ordType!=="limit"||
          compareDecimal(order.sz,proposal.sz)!==0||compareDecimal(order.px,proposal.px)!==0) {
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
      let algoResult;
      try {
        algoResult=await accountClient.getAlgoOrderByClientId(proposal.algoClientOrderId);
      } catch(error) {
        // OKX 51603 is the documented "order does not exist" response for an
        // absent attached algo. Only this exact response is safe to treat as
        // absence; authentication, transport and all other errors fail closed.
        if(error instanceof Error && error.message==="OKX_LIVE_API_ERROR_51603") {
          algoResult={mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[]};
        } else {
          throw error;
        }
      }
      if(!trusted(algoResult,"OKX_LIVE_PRIVATE_READ")||algoResult.data.length>1) fail("UNTRUSTED_ALGO_LOOKUP");
      const algo=algoResult.data[0]||null;
      const fillHistoryCache={};
      let fillHistory=Object.freeze({verified:true,filledSize:"0",pages:0,relatedFills:Object.freeze([])});
      const cumulativeFilledNotionalUsdt=hasFills
        ? moneyProduct([filledSize,proposal.contractValue,averagePrice]) : 0;
      const terminal=["FILLED","CANCELED","REJECTED"].includes(state);
      const remainingContracts=subtractDecimal(order.sz,filledSize);
      const remainingOrderNotionalUsdt=terminal ? 0 :
        moneyProduct([remainingContracts,proposal.contractValue,proposal.px]);

      // Capture the position snapshot before reading OCO children. Otherwise a
      // child canceled/amended between its lookup and the later snapshot could
      // be stale while still appearing to protect the newer position state.
      const riskState=await getRiskState();
      if(hasFills||algo?.state==="effective") {
        try {
          fillHistory=await verifyCumulativeFills({accountClient,order,proposal,now:clock(),historyCache:fillHistoryCache,positionSnapshotTimestamp:riskState.accountSnapshotTimestamp});
        } catch(error) {
          // OKX order state and fills history are separate reads. On a total
          // mismatch, make exactly one fresh private order read. Defer only if
          // that read proves the same parent order advanced after our first
          // snapshot; a recent timestamp alone is not evidence of a race.
          if(["ORDER_FILL_TOTAL_MISMATCH","ORDER_FILL_HISTORY_FROM_FUTURE"].includes(error?.message)) {
            const refreshedResult=await accountClient.getOrderByClientId(proposal.instrumentId,proposal.clientOrderId);
            if(!trusted(refreshedResult,"OKX_LIVE_PRIVATE_READ")||refreshedResult.data.length!==1) {
              fail("ORDER_FILL_REFRESH_LOOKUP_INVALID");
            }
            const refreshed=refreshedResult.data[0];
            const refreshedCreatedAt=Number(refreshed.cTime),refreshedUpdatedAt=Number(refreshed.uTime);
            if(!Number.isSafeInteger(refreshedCreatedAt)||!Number.isSafeInteger(refreshedUpdatedAt)||
                refreshedCreatedAt!==orderCreatedAt||refreshedUpdatedAt<orderUpdatedAt||
                refreshedUpdatedAt>clock()||refreshed.ordId!==order.ordId||
                refreshed.clOrdId!==proposal.clientOrderId||refreshed.instId!==proposal.instrumentId||
                refreshed.side!==order.side||refreshed.posSide!==order.posSide||
                refreshed.tdMode!==order.tdMode||refreshed.ordType!==order.ordType||
                refreshed.attachAlgoClOrdId!==order.attachAlgoClOrdId||
                compareDecimal(refreshed.sz,order.sz)!==0||compareDecimal(refreshed.px,order.px)!==0||
                compareDecimal(refreshed.accFillSz,order.accFillSz)<0) {
              fail("ORDER_FILL_REFRESH_IDENTITY_MISMATCH");
            }
            if(!Number.isSafeInteger(error?.historyLatestFillTimestamp)||
                refreshedUpdatedAt<error.historyLatestFillTimestamp) {
              fail("ORDER_FILL_REFRESH_PRECEDES_HISTORY");
            }
            mapOrderState(refreshed.state);
            const refreshedFilled=parseDecimal(refreshed.accFillSz,"EXCHANGE_FILL_SIZE_INVALID");
            const refreshedTotal=parseDecimal(refreshed.sz,"EXCHANGE_ORDER_SIZE_INVALID");
            if(refreshedFilled.units*(10n**BigInt(refreshedTotal.scale))>
                refreshedTotal.units*(10n**BigInt(refreshedFilled.scale))) fail("FILLED_SIZE_EXCEEDS_ORDER_SIZE");
            if(compareDecimal(refreshed.accFillSz,"0")>0 &&
                (typeof refreshed.avgPx!=="string"||compareDecimal(refreshed.avgPx,"0")<=0)) {
              fail("EXCHANGE_AVERAGE_FILL_PRICE_INVALID");
            }
            if(typeof error?.historyFilledSize!=="string"||!DECIMAL.test(error.historyFilledSize)||
                compareDecimal(refreshed.accFillSz,error.historyFilledSize)!==0||
                compareDecimal(refreshed.accFillSz,order.accFillSz)<=0) {
              fail("ORDER_FILL_REFRESH_DOES_NOT_EXPLAIN_MISMATCH");
            }
            const deferredAt=clock();
            await ledger.deferReconciliation({intentId,reason:"ORDER_FILL_HISTORY_REFRESHED",now:deferredAt,retryAfterMs:15_000});
            const freezeState=typeof ledger.getFreeze==="function"?await ledger.getFreeze():null;
            return Object.freeze({status:"FILL_HISTORY_PENDING",intentId,
              ...(freezeState&&typeof freezeState.frozen==="boolean"?{scopeFrozen:freezeState.frozen}:{}),
              reason:"ORDER_FILL_HISTORY_REFRESHED"});
          }
          throw error;
        }
      }
      const childVerificationNow=clock();
      const ocoChildren=algo?.state==="effective"
        ? await verifyOcoChildOrders({accountClient,algo,proposal,parentOrder:order,parentFilledSize:filledSize,now:childVerificationNow,historyCache:fillHistoryCache,positionSnapshotTimestamp:riskState.accountSnapshotTimestamp})
        : null;
      const expectedResidual=ocoChildren ? ocoChildren.residualContracts : filledSize;
      const verifiedChildIds=new Set(ocoChildren?.children.map(child=>child.ordId)||[]);
      if(fillHistory.relatedFills.some(fill=>!verifiedChildIds.has(fill.ordId))) {
        fail("UNATTRIBUTED_POSITION_SIDE_FILL");
      }
      const now=clock();
      if(!riskState||riskState.mode!=="live"||riskState.readOnly!==true||
          riskState.source!=="OKX_LIVE_RECONCILIATION"||
          !Number.isSafeInteger(riskState.accountSnapshotTimestamp)||
          riskState.accountSnapshotTimestamp>now||
          now-riskState.accountSnapshotTimestamp>maxSnapshotAgeMs||
          !Array.isArray(riskState.openPositions)||!Array.isArray(riskState.positionRisk)) {
        fail("FRESH_RECONCILED_POSITION_STATE_REQUIRED");
      }
      if(ocoChildren && ocoChildren.latestChildUpdate>=riskState.accountSnapshotTimestamp) {
        fail("OCO_CHILD_SNAPSHOT_ORDER_UNPROVEN");
      }
      const matchingRisk=riskState.positionRisk.filter(p=>p.instrumentId===proposal.instrumentId);
      const matchingPositions=riskState.openPositions.filter(p=>p.instrumentId===proposal.instrumentId);
      if(matchingPositions.length>1) fail("AMBIGUOUS_INSTRUMENT_POSITION");
      let positionRisk=null;
      if(riskState.positionMode==="long_short_mode"){
        const seenSides=new Set();
        for(const item of matchingRisk){
          if(!item||!["long","short"].includes(item.side)||seenSides.has(item.side)) fail("AMBIGUOUS_INSTRUMENT_POSITION");
          seenSides.add(item.side);
        }
        // Hedge mode legitimately has two rows for one instrument. Reconcile
        // only the side belonging to this approved intent; retain aggregate
        // instrument notional separately for account-level exposure limits.
        positionRisk=matchingRisk.find(item=>item.side===proposal.direction)||null;
      }else{
        if(matchingRisk.length>1) fail("AMBIGUOUS_INSTRUMENT_POSITION");
        positionRisk=matchingRisk[0]||null;
      }
      if(positionRisk && positionRisk.side!==proposal.direction) fail("POSITION_SIDE_DOES_NOT_MATCH_ORDER");
      const positionContracts=positionRisk ? String(positionRisk.contracts) : "0";
      // The approved intent is the only permitted source of same-side exposure
      // in this isolated one-position scope. A larger position may include an
      // unrelated/manual fill and cannot be attributed to this intent.
      if (hasFills && compareDecimal(positionContracts,expectedResidual)!==0) {
        fail("POSITION_QUANTITY_MISMATCH");
      }
      // Keep the account-wide instrument notional for risk limits in riskState,
      // but use only this intent's hedge side for protection and reconciliation.
      // An unrelated opposite-side position must not make an unfilled intent
      // appear exposed or trigger a false protection failure.
      const positionNotionalUsdt=positionRisk
        ? moneyProduct([positionContracts,proposal.contractValue,String(positionRisk.markPrice)],"up")
        : 0;
      const latestExecutionUpdate=Math.max(orderUpdatedAt,ocoChildren?.latestChildUpdate||0,ocoChildren?.algoUpdatedAt||0);
      // Millisecond timestamps cannot establish ordering when equal; require the snapshot to be strictly later.
      const snapshotIncludesExecutionUpdate=riskState.accountSnapshotTimestamp>latestExecutionUpdate;
      let positionReconciled=snapshotIncludesExecutionUpdate && (hasFills
        ? compareDecimal(expectedResidual,"0")===0
          ? !positionRisk
          : !!positionRisk && positionNotionalUsdt>0 && compareDecimal(positionContracts,"0")>0
        : !positionRisk);
      // positions-history has no order/client-order identifier. Similar
      // instrument/side/time/size is not sufficient to attribute a close to
      // this intent; retain the reservation until independent attribution exists.
      if(hasFills && compareDecimal(expectedResidual,"0")>0 && !positionRisk && positionNotionalUsdt===0 && terminal) {
        positionReconciled=false;
      }
      const reconciledFilledNotionalUsdt=positionReconciled ? cumulativeFilledNotionalUsdt : 0;
      const protectionVerified=hasFills && positionReconciled && (
        ocoChildren
          ? compareDecimal(ocoChildren.residualContracts,"0")>0 &&
            compareDecimal(ocoChildren.activeRemaining,ocoChildren.residualContracts)===0
          : protectionMatches(algo,proposal,positionContracts)
      );
      if(protectionVerified && !ocoChildren) {
        await recheckLiveOcoProtectionBeforeCommit({
          accountClient,initialAlgo:algo,proposal,positionContracts,
          riskSnapshotTimestamp:riskState.accountSnapshotTimestamp,now:clock()
        });
      }
      const observation={
        verified:true,state,clOrdId:proposal.clientOrderId,observedAt:now,exchangeOrderUpdatedAt:orderUpdatedAt,accountSnapshotAt:riskState.accountSnapshotTimestamp,
        filledSize, ...(ocoChildren ? {ocoChildAttribution:ocoChildren} : {}),
        fillHistoryVerified:fillHistory.verified,fillHistoryPages:fillHistory.pages,
        remainingSize:terminal?"0":remainingContracts,cumulativeFilledNotionalUsdt,remainingOrderNotionalUsdt,positionNotionalUsdt,
        reconciledFilledNotionalUsdt,positionReconciled,protectionVerified,parentTerminal:terminal
      };
      let commitNow=now;
      if(ocoChildren) {
        await recheckOcoChildrenBeforeCommit({accountClient,ocoChildren,algo,proposal,parentOrder:order,
          riskSnapshotTimestamp:riskState.accountSnapshotTimestamp,now:clock()});
      }
      if(ocoChildren || protectionVerified) {
        // Final OCO reads can take long enough to age the position snapshot.
        // Revalidate at commit time so the ledger cannot accept stale evidence.
        commitNow=clock();
        if(!Number.isSafeInteger(commitNow)||commitNow<now||
            riskState.accountSnapshotTimestamp>commitNow||
            commitNow-riskState.accountSnapshotTimestamp>maxSnapshotAgeMs) {
          fail("FRESH_RECONCILED_POSITION_STATE_REQUIRED");
        }
        observation.observedAt=commitNow;
      }
      const recorded=await ledger.recordReconciliation({intentId,observation,now:commitNow});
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
  return Object.freeze({mode:"live",readOnly:true,reconcileIntent});
}

// CI validation branch: no runtime behavior change.
