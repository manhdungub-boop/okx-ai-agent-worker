import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { createOkxDemoStrategyScanner } from "./okx-demo-strategy-scanner.js";

export async function runOkxDemoStrategyScan(fetchImpl=globalThis.fetch,clock=()=>Date.now()) {
  const publicClient=createOkxPublicSwapClient({fetchImpl,timeoutMs:5000});
  const scanner=createOkxDemoStrategyScanner({mode:"demo",publicClient,clock,bar:"5m",candleLimit:100});
  return scanner.scanAll();
}

export async function handleOkxDemoStrategyScanRequest(request,fetchImpl=globalThis.fetch,clock=()=>Date.now()) {
  const url=new URL(request.url);
  if(request.method!=="GET"||url.pathname!=="/api/demo/strategy/scan") return null;
  try {
    const result=await runOkxDemoStrategyScan(fetchImpl,clock);
    return new Response(JSON.stringify(result),{
      status:200,headers:{
        "content-type":"application/json; charset=utf-8",
        "cache-control":"no-store, max-age=0",
        "x-content-type-options":"nosniff"
      }
    });
  } catch (error) {
    const candidate = error instanceof Error && typeof error.message === "string" ? error.message : "";
    const allowed = new Set([
      "OKX_PUBLIC_NETWORK_CANDLES_ERROR","OKX_PUBLIC_NETWORK_TICKER_ERROR",
      "OKX_PUBLIC_NETWORK_INSTRUMENTS_ERROR","OKX_PUBLIC_NETWORK_MARK_PRICE_ERROR",
      "OKX_PUBLIC_NETWORK_FUNDING_RATE_ERROR","OKX_PUBLIC_NETWORK_UNKNOWN_ERROR",
      "OKX_PUBLIC_HTTP_ERROR","OKX_PUBLIC_CONTENT_TYPE_INVALID","OKX_PUBLIC_BODY_STREAM_REQUIRED",
      "OKX_PUBLIC_RESPONSE_TOO_LARGE","OKX_PUBLIC_JSON_INVALID","OKX_PUBLIC_API_ERROR",
      "OKX_PUBLIC_BODY_INVALID","OKX_PUBLIC_REQUEST_TIMEOUT","OKX_PUBLIC_CANDLE_COUNT_INVALID",
      "OKX_PUBLIC_CANDLE_ROW_INVALID","OKX_PUBLIC_CANDLE_VALUES_INVALID",
      "OKX_CANDLE_COUNT_INVALID","OKX_CANDLE_ROW_INVALID","OKX_CANDLE_VALUES_INVALID",
      "OKX_MARKET_DATA_MISSING","OKX_MARKET_TIMESTAMP_INVALID","OKX_FUNDING_DATA_INVALID",
      "OKX_INSTRUMENT_NOT_TRADABLE","OKX_RESPONSE_INVALID",
      "OKX_HISTORY_CANDLE_COUNT_INVALID","OKX_HISTORY_CANDLE_ROW_INVALID",
      "OKX_HISTORY_CANDLE_VALUES_INVALID","OKX_POSITION_TIERS_INVALID",
      "TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED","INVALID_DEMO_STRATEGY_SCANNER",
      "INVALID_OKX_PUBLIC_CLIENT_CONFIGURATION","INVALID_CANDLE_QUERY",
      "INVALID_HISTORY_CANDLE_QUERY","DEMO_MODE_REQUIRED","INSTRUMENT_NOT_ALLOWED",
      "INVALID_CANDLE_BAR","INVALID_NOW_TIMESTAMP","OKX_CANDLE_RESPONSE_ERROR",
      "INSUFFICIENT_OR_EXCESSIVE_CANDLES","INVALID_CANDLE_ROW","INVALID_CANDLE_VALUES",
      "INSUFFICIENT_CLOSED_CANDLES","FUTURE_CANDLE_TIMESTAMP","STALE_CANDLE_DATA",
      "INVALID_SWAP_INSTRUMENT","INVALID_SPOT_INSTRUMENT","OKX_RESPONSE_INVALID"
    ]);
    const diagnosticCode = allowed.has(candidate)
      ? candidate
      : error?.name === "TypeError"
        ? "OKX_PUBLIC_NETWORK_ERROR"
        : error?.name === "AbortError"
          ? "OKX_PUBLIC_REQUEST_ABORTED"
          : "OKX_PUBLIC_FETCH_OR_SCAN_FAILED";
    return new Response(JSON.stringify({error:"STRATEGY_SCAN_UNAVAILABLE",diagnosticCode}),{
      status:503,headers:{
        "content-type":"application/json; charset=utf-8",
        "cache-control":"no-store, max-age=0",
        "x-content-type-options":"nosniff"
      }
    });
  }
}
