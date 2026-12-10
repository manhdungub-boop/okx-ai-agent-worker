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
      "OKX_PUBLIC_HTTP_ERROR","OKX_PUBLIC_CONTENT_TYPE_INVALID","OKX_PUBLIC_BODY_STREAM_REQUIRED",
      "OKX_PUBLIC_RESPONSE_TOO_LARGE","OKX_PUBLIC_JSON_INVALID","OKX_PUBLIC_API_ERROR",
      "OKX_PUBLIC_BODY_INVALID","OKX_PUBLIC_BODY_STREAM_REQUIRED",
      "OKX_PUBLIC_REQUEST_TIMEOUT","OKX_PUBLIC_CANDLE_COUNT_INVALID","OKX_PUBLIC_CANDLE_ROW_INVALID",
      "OKX_PUBLIC_CANDLE_VALUES_INVALID","OKX_CANDLE_COUNT_INVALID","OKX_CANDLE_ROW_INVALID",
      "OKX_CANDLE_VALUES_INVALID","OKX_MARKET_DATA_MISSING","OKX_MARKET_TIMESTAMP_INVALID",
      "OKX_FUNDING_DATA_INVALID","OKX_INSTRUMENT_NOT_TRADABLE","TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED",
      "INVALID_DEMO_STRATEGY_SCANNER","INSTRUMENT_NOT_ALLOWED"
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
