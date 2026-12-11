const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const EXPECTED_CTV_CCY=Object.freeze({"BTC-USDT-SWAP":"BTC","ETH-USDT-SWAP":"ETH"});
const HOUR_MS=3600000;
function fail(code){throw new Error(code);}
function positive(value){return typeof value==="number"&&Number.isFinite(value)&&value>0;}
function decimal(value){return typeof value==="string"&&/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)&&Number.isFinite(Number(value));}

/**
 * Apply only settled funding cashflows to one simulated linear USDT-SWAP trade.
 * The mark-price 1H candle must open exactly at fundingTime; no nearest-price
 * substitution is allowed. Boundary-equal events fail closed because 5m OHLC
 * cannot establish whether the position existed at the exact settlement instant.
 */
export function applyOkxRealizedFundingToTrade(trade,{
 fundingHistory,markPriceHistory,contractSpec,contracts=1,side=trade?.side??"long",
 coverageStartTs,coverageEndTs
}={}){
 if(!trade||!Number.isSafeInteger(trade.entryTimestamp)||!Number.isSafeInteger(trade.exitTimestamp)||
    trade.exitTimestamp<trade.entryTimestamp||!positive(trade.entryPrice)||
    typeof trade.netReturnPct!=="number"||!Number.isFinite(trade.netReturnPct))fail("FUNDING_TRADE_INVALID");
 const instId=trade.instrumentId??contractSpec?.instrumentId;
 if(!ALLOWED.has(instId)||!fundingHistory||fundingHistory.code!=="0"||
    fundingHistory.source!=="OKX_PUBLIC_REST"||fundingHistory.authenticated!==false||
    fundingHistory.instrumentId!==instId||!Array.isArray(fundingHistory.data)||
    !markPriceHistory||markPriceHistory.code!=="0"||markPriceHistory.source!=="OKX_PUBLIC_REST"||
    markPriceHistory.authenticated!==false||markPriceHistory.instrumentId!==instId||
    markPriceHistory.bar!=="1H"||!Array.isArray(markPriceHistory.data))fail("TRUSTED_FUNDING_HISTORY_REQUIRED");
 if(fundingHistory.complete!==true||!Number.isSafeInteger(coverageStartTs)||!Number.isSafeInteger(coverageEndTs)||
    coverageStartTs>trade.entryTimestamp||coverageEndTs<trade.exitTimestamp)fail("FUNDING_HISTORY_COVERAGE_INCOMPLETE");
 const expectedCtValCcy=EXPECTED_CTV_CCY[instId];
 if(!contractSpec||contractSpec.instrumentId!==instId||contractSpec.ctType!=="linear"||
    contractSpec.settleCcy!=="USDT"||!decimal(contractSpec.ctVal)||Number(contractSpec.ctVal)<=0||
    contractSpec.ctValCcy!==expectedCtValCcy||
    (contractSpec.baseCcy!=null&&contractSpec.baseCcy!==""&&contractSpec.baseCcy!==expectedCtValCcy)||
    !decimal(contractSpec.lotSz)||Number(contractSpec.lotSz)<=0||
    !decimal(contractSpec.minSz)||Number(contractSpec.minSz)<=0)fail("FUNDING_CONTRACT_SPEC_INVALID");
 if(!positive(contracts)||contracts<Number(contractSpec.minSz)||
    Math.abs(contracts/Number(contractSpec.lotSz)-Math.round(contracts/Number(contractSpec.lotSz)))>1e-9||
    !["long","short"].includes(side))fail("FUNDING_POSITION_SPEC_INVALID");
 const events=new Map();
 for(const row of fundingHistory.data){
  if(!row||row.instId!==instId||typeof row.fundingTime!=="string"||!/^\d{13}$/.test(row.fundingTime)||
     !decimal(row.realizedRate))fail("FUNDING_HISTORY_ROW_INVALID");
  const ts=Number(row.fundingTime);
  if(ts%HOUR_MS!==0)fail("FUNDING_SETTLEMENT_TIME_UNSUPPORTED");
  if(events.has(ts))fail("FUNDING_HISTORY_DUPLICATE");
  events.set(ts,Number(row.realizedRate));
 }
 const marks=new Map();
 for(const row of markPriceHistory.data){
  if(!Array.isArray(row)||row.length<6||typeof row[0]!=="string"||!/^\d{13}$/.test(row[0])||
     String(row[5])!=="1"||!positive(Number(row[1])))fail("MARK_PRICE_HISTORY_ROW_INVALID");
  const ts=Number(row[0]);
  if(ts%HOUR_MS!==0||marks.has(ts))fail("MARK_PRICE_HISTORY_TIMESTAMP_INVALID");
  marks.set(ts,Number(row[1]));
 }
 const ctVal=Number(contractSpec.ctVal),entryNotional=contracts*ctVal*trade.entryPrice;
 if(!positive(entryNotional))fail("FUNDING_ENTRY_NOTIONAL_INVALID");
 let fundingCashflowUsdt=0,fundingPaidUsdt=0,fundingReceivedUsdt=0,fundingEventsApplied=0;
 const applied=[];
 for(const [fundingTime,realizedRate] of [...events.entries()].sort((a,b)=>a[0]-b[0])){
  if(fundingTime===trade.entryTimestamp||fundingTime===trade.exitTimestamp)
   fail("FUNDING_SETTLEMENT_BOUNDARY_AMBIGUOUS");
  if(fundingTime<=trade.entryTimestamp||fundingTime>=trade.exitTimestamp)continue;
  const markPrice=marks.get(fundingTime);
  if(!positive(markPrice))fail("FUNDING_SETTLEMENT_MARK_PRICE_MISSING");
  const notional=contracts*ctVal*markPrice;
  const cashflow=(side==="long"?-1:1)*realizedRate*notional;
  if(!Number.isFinite(cashflow))fail("FUNDING_CASHFLOW_INVALID");
  fundingCashflowUsdt+=cashflow;
  if(cashflow<0)fundingPaidUsdt+=-cashflow;else fundingReceivedUsdt+=cashflow;
  fundingEventsApplied++;
  applied.push(Object.freeze({fundingTime,realizedRate,markPrice,notionalUsdt:notional,cashflowUsdt:cashflow}));
 }
 const fundingReturnPct=fundingCashflowUsdt/entryNotional*100;
 return Object.freeze({fundingCashflowUsdt,fundingPaidUsdt,fundingReceivedUsdt,
  fundingEventsApplied,fundingReturnPct,
  netReturnPct:trade.netReturnPct+fundingReturnPct,events:Object.freeze(applied)});
}
