import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { loadOkxDemoHistoryCandles } from "./okx-demo-history-candle-loader.js";
import { runOkxDemoStrategyBacktest } from "./okx-demo-strategy-backtest.js";

const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const SAFE_FAILURE_CODES=new Set([
 "INVALID_HISTORY_CANDLE_LOADER","UNTRUSTED_LATEST_CANDLE_PAGE",
 "UNTRUSTED_HISTORY_CANDLE_PAGE","HISTORY_CANDLE_ROW_INVALID",
 "INSUFFICIENT_HISTORY_FOR_BACKTEST","HISTORY_CANDLE_PAGE_STALE","HISTORY_CANDLE_CURSOR_NOT_OLDER",
 "TRUSTED_HISTORY_CANDLES_REQUIRED","HISTORICAL_CANDLE_INVALID",
 "HISTORICAL_CANDLE_COUNT_INVALID","HISTORICAL_CANDLE_GAP","HISTORICAL_CANDLE_DUPLICATE_TIMESTAMP",
 "HISTORICAL_CANDLE_DATA_STALE","INVALID_BACKTEST_CONFIGURATION",
 "DEMO_MODE_REQUIRED","OKX_PUBLIC_REQUEST_TIMEOUT","OKX_PUBLIC_HTTP_ERROR",
 "OKX_PUBLIC_NETWORK_CANDLES_ERROR","OKX_PUBLIC_NETWORK_INSTRUMENTS_ERROR",
 "OKX_PUBLIC_NETWORK_FUNDING_RATE_HISTORY_ERROR","OKX_PUBLIC_NETWORK_MARK_PRICE_CANDLES_ERROR","OKX_PUBLIC_REDIRECT_REJECTED","OKX_PUBLIC_REDIRECT_LIMIT",
 "OKX_PUBLIC_RESPONSE_TOO_LARGE","OKX_PUBLIC_CONTENT_TYPE_INVALID","OKX_PUBLIC_JSON_INVALID",
 "OKX_PUBLIC_API_ERROR","OKX_PUBLIC_BODY_STREAM_REQUIRED","INVALID_FUNDING_HISTORY_QUERY",
 "OKX_FUNDING_HISTORY_COUNT_INVALID","OKX_FUNDING_HISTORY_ROW_INVALID","INVALID_MARK_PRICE_HISTORY_QUERY",
 "OKX_MARK_PRICE_HISTORY_COUNT_INVALID","OKX_MARK_PRICE_HISTORY_ROW_INVALID","FUNDING_HISTORY_PAGE_LIMIT_REACHED",
 "FUNDING_HISTORY_COVERAGE_INCOMPLETE","FUNDING_MARK_PRICE_COVERAGE_INCOMPLETE","TRUSTED_FUNDING_HISTORY_REQUIRED",
 "FUNDING_HISTORY_ROW_INVALID","FUNDING_SETTLEMENT_TIME_UNSUPPORTED","FUNDING_HISTORY_DUPLICATE",
 "MARK_PRICE_HISTORY_ROW_INVALID","MARK_PRICE_HISTORY_TIMESTAMP_INVALID","FUNDING_SETTLEMENT_MARK_PRICE_MISSING",
 "FUNDING_SETTLEMENT_BOUNDARY_AMBIGUOUS","FUNDING_CONTRACT_SPEC_INVALID","FUNDING_POSITION_SPEC_INVALID",
 "FUNDING_TRADE_INVALID","OKX_INSTRUMENT_NOT_TRADABLE","FUNDING_ENTRY_NOTIONAL_INVALID","FUNDING_CASHFLOW_INVALID","OKX_PUBLIC_BODY_INVALID","OKX_CANDLE_COUNT_INVALID","OKX_CANDLE_ROW_INVALID",
 "OKX_CANDLE_VALUES_INVALID","OKX_CANDLE_CURSOR_NOT_OLDER","INVALID_HISTORY_CANDLE_QUERY","OKX_HISTORY_CANDLE_COUNT_INVALID",
 "OKX_HISTORY_CANDLE_ROW_INVALID","OKX_HISTORY_CANDLE_VALUES_INVALID"
]);
const HEADERS={
 "content-type":"application/json; charset=utf-8",
 "cache-control":"no-store, max-age=0",
 "pragma":"no-cache",
 "x-content-type-options":"nosniff",
 "vary":"cookie"
};
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:HEADERS});}

/**
 * Reviewer-authenticated, bounded, public-data-only strategy research endpoint.
 * Accepts either the app-facing instrumentId or OKX-native instId query name,
 * but never both. It loads bounded closed-candle history and never creates
 * a proposal or order.
 */
export async function handleOkxDemoStrategyBacktestRequest(request,{
 authenticateRequest,fetchImpl=globalThis.fetch,clock=()=>Date.now(),
 publicClientFactory=createOkxPublicSwapClient
}={}){
 const url=new URL(request.url);
 if(request.method!=="GET"||url.pathname!=="/api/demo/strategy/backtest")return null;
 if(typeof authenticateRequest!=="function"||typeof fetchImpl!=="function"||
    typeof clock!=="function"||typeof publicClientFactory!=="function"){
  return json({error:"STRATEGY_BACKTEST_UNAVAILABLE",reason:"RUNTIME_CONFIGURATION_INVALID"},503);
 }
 try{
  const reviewer=await authenticateRequest(request);
  if(!reviewer||!Array.isArray(reviewer.roles)||!reviewer.roles.includes("reviewer")){
   return json({error:"REVIEWER_AUTHENTICATION_REQUIRED"},401);
  }
  const keys=[...url.searchParams.keys()];
  const instrumentIdValues=url.searchParams.getAll("instrumentId");
  const instIdValues=url.searchParams.getAll("instId");
  const validShape=keys.length===1&&
   ((keys[0]==="instrumentId"&&instrumentIdValues.length===1&&instIdValues.length===0)||
    (keys[0]==="instId"&&instIdValues.length===1&&instrumentIdValues.length===0));
  const instrumentId=keys[0]==="instId"?instIdValues[0]:instrumentIdValues[0];
  if(!validShape||!ALLOWED.has(instrumentId)){
   return json({error:"INVALID_STRATEGY_INSTRUMENT",
    allowedInstruments:[...ALLOWED],acceptedParameterNames:["instrumentId","instId"]},400);
  }
  const publicClient=publicClientFactory({fetchImpl,timeoutMs:5000});
  const history=await loadOkxDemoHistoryCandles({
   mode:"demo",publicClient,instrumentId,clock,pageSize:100,maxPages:6,minCandles:500
  });
  const contractSpec=await publicClient.getInstrument(instrumentId);
  const rawFunding=await publicClient.getFundingRateHistory(instrumentId,400);
  if(rawFunding.data.length>=400)throw new Error("FUNDING_HISTORY_PAGE_LIMIT_REACHED");
  const coverageStartTs=Number(history.data[0][0]),coverageEndTs=Number(history.data.at(-1)[0]);
  const fundingTimes=rawFunding.data.map(row=>Number(row.fundingTime));
  fundingTimes.sort((a,b)=>a-b);
  if(!fundingTimes.length||Math.min(...fundingTimes)>coverageStartTs||
     Math.max(...fundingTimes)<coverageEndTs-8*3600000||
     fundingTimes.some((time,index)=>index>0&&time-fundingTimes[index-1]>8*3600000))
   throw new Error("FUNDING_HISTORY_COVERAGE_INCOMPLETE");
  const fundingHistory=Object.freeze({...rawFunding,complete:true});
  const rawMarks=await publicClient.getHistoryMarkPriceCandles(instrumentId,"1H",100);
  const completedMarks=rawMarks.data.filter(row=>String(row[5])==="1");
  const markTimes=new Set(completedMarks.map(row=>Number(row[0])));
  for(const row of rawFunding.data){
   const ts=Number(row.fundingTime);
   if(ts>coverageStartTs&&ts<coverageEndTs&&!markTimes.has(ts))
    throw new Error("FUNDING_MARK_PRICE_COVERAGE_INCOMPLETE");
  }
  const markPriceHistory=Object.freeze({...rawMarks,data:Object.freeze(completedMarks)});
  const backtest=runOkxDemoStrategyBacktest({
   mode:"demo",instrumentId,payload:history,clock,fundingHistory,markPriceHistory,contractSpec
  });
  return json({
   mode:"demo",source:"OKX_PUBLIC_CLOSED_CANDLE_BACKTEST",
   readOnly:true,ordersSubmitted:false,proposalCreated:false,
   strategy:backtest.strategy,instrumentId:backtest.instrumentId,
   bar:backtest.bar,candleCount:backtest.candleCount,
   historyPages:history.pagesFetched,fundingEventsAvailable:fundingHistory.data.length,
   fundingMarkCandlesAvailable:markPriceHistory.data.length,splitTimestamp:backtest.splitTimestamp,
   assumptions:backtest.assumptions,
   inSample:backtest.inSample.metrics,
   outOfSample:backtest.outOfSample.metrics,
   researchGate:backtest.gate
  });
 }catch(error){
  const code=typeof error?.message==="string"&&SAFE_FAILURE_CODES.has(error.message)
   ?error.message:"UNCLASSIFIED_BACKTEST_FAILURE";
  return json({error:"STRATEGY_BACKTEST_UNAVAILABLE",reason:code},503);
 }
}
