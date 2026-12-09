import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { loadOkxDemoHistoryCandles } from "./okx-demo-history-candle-loader.js";
import { runOkxDemoStrategyBacktest } from "./okx-demo-strategy-backtest.js";

const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const SAFE_FAILURES=new Set([
 "INVALID_OKX_PUBLIC_CLIENT_CONFIGURATION","OKX_PUBLIC_REQUEST_TIMEOUT","OKX_PUBLIC_HTTP_ERROR",
 "OKX_PUBLIC_RESPONSE_TOO_LARGE","OKX_PUBLIC_CONTENT_TYPE_INVALID","OKX_PUBLIC_JSON_INVALID",
 "OKX_PUBLIC_API_ERROR","OKX_INSTRUMENT_NOT_TRADABLE","INVALID_CANDLE_QUERY",
 "OKX_CANDLE_COUNT_INVALID","OKX_CANDLE_ROW_INVALID","OKX_CANDLE_VALUES_INVALID",
 "INVALID_HISTORY_CANDLE_QUERY","OKX_HISTORY_CANDLE_COUNT_INVALID",
 "OKX_HISTORY_CANDLE_ROW_INVALID","OKX_HISTORY_CANDLE_VALUES_INVALID",
 "INVALID_HISTORY_CANDLE_LOADER","UNTRUSTED_LATEST_CANDLE_PAGE",
 "UNTRUSTED_HISTORY_CANDLE_PAGE","HISTORY_CANDLE_ROW_INVALID",
 "INSUFFICIENT_HISTORY_FOR_BACKTEST","HISTORY_CANDLE_PAGE_STALE",
 "DEMO_MODE_REQUIRED","TRUSTED_HISTORY_CANDLES_REQUIRED","HISTORICAL_CANDLE_INVALID",
 "HISTORICAL_CANDLE_COUNT_INVALID","HISTORICAL_CANDLE_GAP","HISTORICAL_CANDLE_DATA_STALE",
 "INVALID_BACKTEST_CONFIGURATION"
]);
const HEADERS={
 "content-type":"application/json; charset=utf-8",
 "cache-control":"no-store, max-age=0",
 "pragma":"no-cache",
 "x-content-type-options":"nosniff",
 "vary":"cookie"
};
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:HEADERS});}
function safeFailure(error){
 const code=typeof error?.message==="string"?error.message:"";
 return SAFE_FAILURES.has(code)?code:"BACKTEST_PROCESSING_FAILED";
}

/**
 * Reviewer-authenticated, bounded, public-data-only strategy research endpoint.
 * It loads at most forty paced 300-candle pages and never creates a proposal or order.
 */
export async function handleOkxDemoStrategyBacktestRequest(request,{
 authenticateRequest,fetchImpl=globalThis.fetch,clock=()=>Date.now(),
 publicClientFactory=createOkxPublicSwapClient
}={}){
 const url=new URL(request.url);
 if(request.method!=="GET"||url.pathname!=="/api/demo/strategy/backtest")return null;
 if(typeof authenticateRequest!=="function"||typeof fetchImpl!=="function"||
    typeof clock!=="function"||typeof publicClientFactory!=="function"){
  return json({error:"STRATEGY_BACKTEST_UNAVAILABLE",diagnostic:"BACKTEST_CONFIGURATION_UNAVAILABLE"},503);
 }
 let stage="AUTHENTICATION";
 try{
  const reviewer=await authenticateRequest(request);
  if(!reviewer||!Array.isArray(reviewer.roles)||!reviewer.roles.includes("reviewer")){
   return json({error:"REVIEWER_AUTHENTICATION_REQUIRED"},401);
  }
  const instrumentValues=url.searchParams.getAll("instrumentId");
  // Chat clients and link previews may append UTM attribution parameters.
  // Ignore only standard utm_* keys; reject all other unknown parameters.
  const unexpectedParams=[...url.searchParams.keys()].filter(key=>
   key!=="instrumentId"&&!/^utm_[a-z0-9_]+$/i.test(key)
  );
  if(instrumentValues.length!==1||unexpectedParams.length>0||!ALLOWED.has(instrumentValues[0])){
   return json({error:"INVALID_STRATEGY_INSTRUMENT"},400);
  }
  const instrumentId=instrumentValues[0];
  stage="PUBLIC_CLIENT_INITIALIZATION";
  const publicClient=publicClientFactory({fetchImpl,timeoutMs:5000});
  stage="HISTORY_LOADING";
  const history=await loadOkxDemoHistoryCandles({
   mode:"demo",publicClient,instrumentId,clock,pageSize:300,maxPages:40,minCandles:500
  });
  stage="STRATEGY_CALCULATION";
  const backtest=runOkxDemoStrategyBacktest({
   mode:"demo",instrumentId,payload:history,clock
  });
  stage="RESPONSE_SERIALIZATION";
  return json({
   mode:"demo",source:"OKX_PUBLIC_CLOSED_CANDLE_BACKTEST",
   readOnly:true,ordersSubmitted:false,proposalCreated:false,
   strategy:backtest.strategy,instrumentId:backtest.instrumentId,
   bar:backtest.bar,candleCount:backtest.candleCount,lastCandleTimestamp:backtest.lastCandleTimestamp,
   historyPages:history.pagesFetched,splitTimestamp:backtest.splitTimestamp,
   assumptions:backtest.assumptions,
   inSample:backtest.inSample.metrics,
   outOfSample:backtest.outOfSample.metrics,
   researchGate:backtest.gate
  });
 }catch(error){
  const diagnostic=safeFailure(error);
  const stageFailure=({AUTHENTICATION:"BACKTEST_AUTHENTICATION_FAILED",PUBLIC_CLIENT_INITIALIZATION:"BACKTEST_PUBLIC_CLIENT_INITIALIZATION_FAILED",HISTORY_LOADING:"BACKTEST_HISTORY_LOADING_FAILED",STRATEGY_CALCULATION:"BACKTEST_STRATEGY_CALCULATION_FAILED",RESPONSE_SERIALIZATION:"BACKTEST_RESPONSE_SERIALIZATION_FAILED"})[stage];
  return json({error:"STRATEGY_BACKTEST_UNAVAILABLE",diagnostic:diagnostic==="BACKTEST_PROCESSING_FAILED"?stageFailure:diagnostic},503);
 }
}
