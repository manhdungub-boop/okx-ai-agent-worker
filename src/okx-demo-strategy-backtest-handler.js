import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { loadOkxDemoHistoryCandles } from "./okx-demo-history-candle-loader.js";
import { runOkxDemoStrategyBacktest } from "./okx-demo-strategy-backtest.js";

const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const TRACKING_PARAM=/^utm_[a-z0-9_]+$/;
const ALLOWED_TRACKING_PARAMS=new Set(["gclid","fbclid"]);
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
 * It loads at most two 300-candle pages and never creates a proposal or order.
 */
export async function handleOkxDemoStrategyBacktestRequest(request,{
 authenticateRequest,fetchImpl=globalThis.fetch,clock=()=>Date.now(),
 publicClientFactory=createOkxPublicSwapClient
}={}){
 const url=new URL(request.url);
 if(request.method!=="GET"||url.pathname!=="/api/demo/strategy/backtest")return null;
 if(typeof authenticateRequest!=="function"||typeof fetchImpl!=="function"||
    typeof clock!=="function"||typeof publicClientFactory!=="function"){
  return json({error:"STRATEGY_BACKTEST_UNAVAILABLE"},503);
 }
 try{
  const reviewer=await authenticateRequest(request);
  if(!reviewer||!Array.isArray(reviewer.roles)||!reviewer.roles.includes("reviewer")){
   return json({error:"REVIEWER_AUTHENTICATION_REQUIRED"},401);
  }
  const instrumentValues=url.searchParams.getAll("instrumentId");
  const unexpectedParams=[...url.searchParams.keys()].filter(name=>
   name!=="instrumentId"&&!TRACKING_PARAM.test(name)&&!ALLOWED_TRACKING_PARAMS.has(name)
  );
  if(instrumentValues.length!==1||unexpectedParams.length>0||!ALLOWED.has(instrumentValues[0])){
   return json({error:"INVALID_STRATEGY_INSTRUMENT"},400);
  }
  const instrumentId=instrumentValues[0];
  const publicClient=publicClientFactory({fetchImpl,timeoutMs:5000});
  const history=await loadOkxDemoHistoryCandles({
   mode:"demo",publicClient,instrumentId,clock,pageSize:300,maxPages:2,minCandles:500
  });
  const backtest=runOkxDemoStrategyBacktest({
   mode:"demo",instrumentId,payload:history,clock
  });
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
 }catch{
  return json({error:"STRATEGY_BACKTEST_UNAVAILABLE"},503);
 }
}
