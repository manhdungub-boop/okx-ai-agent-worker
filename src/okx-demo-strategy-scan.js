import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { createOkxDemoStrategyScanner } from "./okx-demo-strategy-scanner.js";

const SAFE_FAILURE_CODES = new Set([
  "OKX_PUBLIC_REQUEST_TIMEOUT",
  "OKX_PUBLIC_HTTP_ERROR",
  "OKX_PUBLIC_CONTENT_TYPE_INVALID",
  "OKX_PUBLIC_JSON_INVALID",
  "OKX_PUBLIC_API_ERROR",
  "OKX_PUBLIC_RESPONSE_TOO_LARGE",
  "OKX_INSTRUMENT_NOT_TRADABLE",
  "OKX_MARKET_DATA_MISSING",
  "OKX_MARKET_TIMESTAMP_INVALID",
  "OKX_FUNDING_DATA_INVALID",
  "OKX_CANDLE_COUNT_INVALID",
  "OKX_CANDLE_ROW_INVALID",
  "OKX_CANDLE_VALUES_INVALID",
  "TRUSTED_FRESH_PUBLIC_MARKET_DATA_REQUIRED",
  "INSUFFICIENT_CLOSED_CANDLES",
]);

let cachedScanResult = null;
let cachedScanUntil = 0;
let cachedScanFailure = null;
let cachedScanFailureUntil = 0;
let scanInFlight = null;
let publicFetchQueue = Promise.resolve();
let lastPublicFetchAt = 0;

function safeFailureCode(error) {
  const code = typeof error?.message === "string" ? error.message : "";
  if (SAFE_FAILURE_CODES.has(code)) return code;
  if (/^OKX_PUBLIC_FETCH_FAILED_[A-Z0-9_]{1,100}$/.test(code)) return code;
  if (/^OKX_PUBLIC_HTTP_STATUS_[1-5][0-9]{2}_[A-Z0-9_]{1,64}$/.test(code)) return code;
  if (/^OKX_PUBLIC_REDIRECT_BLOCKED_[A-Z0-9_.-]{1,100}$/.test(code)) return code;
  if (/^OKX_PUBLIC_(?:HTTP_STATUS_429_[A-Z0-9_]+_RETRY_AFTER_\d{1,3}|RATE_LIMIT_COOLDOWN_\d{1,3}_[A-Z0-9_]+)$/.test(code)) return code;
  return "UNKNOWN";
}

function retryAfterSeconds(response, now = Date.now()) {
  const value = response?.headers?.get?.("retry-after");
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Math.max(1, Math.min(120, Number(value.trim())));
  }
  if (typeof value === "string") {
    const at = Date.parse(value);
    if (Number.isFinite(at)) return Math.max(1, Math.min(120, Math.ceil((at - now) / 1000)));
  }
  return 30;
}

function retryAfterFromCode(code) {
  const match = typeof code === "string" ? code.match(/_(?:RETRY_AFTER|COOLDOWN)_(\d+)(?:_|$)/) : null;
  return match ? Math.max(1, Math.min(120, Number(match[1]))) : 2;
}

function createSafePublicFetch(fetchImpl) {
  const throttle = fetchImpl === globalThis.fetch;
  let publicCooldownUntil = 0;
  let publicCooldownSeconds = 30;
  return async (input, init) => {
    let endpoint = "UNKNOWN";
    try {
      const url = new URL(typeof input === "string" ? input : input?.url);
      endpoint = url.pathname.split("/api/v5/")[1]?.replaceAll("/", "_").replaceAll("-", "_").toUpperCase() || "UNKNOWN";
    } catch {}

    const performFetch = async () => {
      try {
        if (Date.now() < publicCooldownUntil) {
          throw new Error("OKX_PUBLIC_RATE_LIMIT_COOLDOWN_" + publicCooldownSeconds + "_" + endpoint);
        }
        // Manual mode preserves the no-follow policy while allowing a sanitized redirect diagnosis.
        const response = await fetchImpl(input, {...init, redirect:"manual"});
        if (response?.status === 429) {
          publicCooldownSeconds = retryAfterSeconds(response);
          publicCooldownUntil = Date.now() + publicCooldownSeconds * 1000;
          throw new Error("OKX_PUBLIC_HTTP_STATUS_429_" + endpoint + "_RETRY_AFTER_" + publicCooldownSeconds);
        }
        if (response && response.status >= 300 && response.status < 400) {
          let host = "UNKNOWN";
          try {
            const location = response.headers?.get?.("location");
            if (location) host = new URL(location).hostname.toUpperCase().replace(/[^A-Z0-9.-]/g, "_");
          } catch {}
          throw new Error("OKX_PUBLIC_REDIRECT_BLOCKED_" + host + "_" + endpoint);
        }
        if (!response || response.status !== 200 || response.ok !== true) {
          const status = Number.isInteger(response?.status) ? response.status : 0;
          throw new Error("OKX_PUBLIC_HTTP_STATUS_" + status + "_" + endpoint);
        }
        return response;
      } catch (error) {
        if (typeof error?.message === "string" && error.message.startsWith("OKX_PUBLIC_")) throw error;
        if (error?.name === "AbortError" || error?.message === "OKX_PUBLIC_REQUEST_TIMEOUT") {
          throw new Error("OKX_PUBLIC_REQUEST_TIMEOUT");
        }
        const type = error?.name === "TypeError" ? "TYPEERROR" : "ERROR";
        const cause = typeof error?.cause?.code === "string"
          ? "_" + error.cause.code.toUpperCase().replace(/[^A-Z0-9_]/g, "").slice(0, 40)
          : "";
        throw new Error("OKX_PUBLIC_FETCH_FAILED_" + endpoint + "_" + type + cause);
      }
    };

    if (!throttle) return performFetch();

    let release;
    const previous = publicFetchQueue;
    publicFetchQueue = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      const delay = Math.max(0, lastPublicFetchAt + 150 - Date.now());
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      lastPublicFetchAt = Date.now();
      return await performFetch();
    } finally {
      release();
    }
  };
}

export async function runOkxDemoStrategyScan(fetchImpl=globalThis.fetch,clock=()=>Date.now()) {
  const publicClient=createOkxPublicSwapClient({fetchImpl:createSafePublicFetch(fetchImpl),timeoutMs:5000});
  const scanner=createOkxDemoStrategyScanner({mode:"demo",publicClient,clock,bar:"5m",candleLimit:100});
  return scanner.scanAll();
}

function jsonResponse(body,status,extraHeaders={}) {
  return new Response(JSON.stringify(body),{
    status,headers:{
      "content-type":"application/json; charset=utf-8",
      "cache-control":"no-store, max-age=0",
      "x-content-type-options":"nosniff",
      ...extraHeaders
    }
  });
}

export async function handleOkxDemoStrategyScanRequest(request,fetchImpl=globalThis.fetch,clock=()=>Date.now()) {
  const url=new URL(request.url);
  if(request.method!=="GET"||url.pathname!=="/api/demo/strategy/scan") return null;

  const now=clock();
  if(cachedScanResult && now<cachedScanUntil) return jsonResponse(cachedScanResult,200);
  if(cachedScanFailure && now<cachedScanFailureUntil) {
    const retryAfter=String(cachedScanFailure.includes("_429_")||cachedScanFailure.includes("RATE_LIMIT_COOLDOWN")
      ? retryAfterFromCode(cachedScanFailure) : 2);
    return jsonResponse({error:"STRATEGY_SCAN_UNAVAILABLE",reason:cachedScanFailure},503,{"retry-after":retryAfter});
  }

  try {
    if(!scanInFlight) {
      scanInFlight=runOkxDemoStrategyScan(fetchImpl,clock)
        .then(result=>{
          cachedScanResult=result;
          cachedScanUntil=clock()+5000;
          cachedScanFailure=null;
          cachedScanFailureUntil=0;
          return result;
        })
        .catch(error=>{
          cachedScanFailure=safeFailureCode(error);
          cachedScanFailureUntil=clock()+(cachedScanFailure.includes("_429_")||cachedScanFailure.includes("RATE_LIMIT_COOLDOWN")
            ? retryAfterFromCode(cachedScanFailure)*1000 : 2000);
          throw error;
        })
        .finally(()=>{scanInFlight=null;});
    }
    const result=await scanInFlight;
    return jsonResponse(result,200);
  } catch (error) {
    const reason=safeFailureCode(error);
    console.error("OKX_DEMO_STRATEGY_SCAN_FAILED",reason);
    const retryAfter=String(reason.includes("_429_")||reason.includes("RATE_LIMIT_COOLDOWN")
      ? retryAfterFromCode(reason) : 2);
    return jsonResponse({error:"STRATEGY_SCAN_UNAVAILABLE",reason},503,{"retry-after":retryAfter});
  }
}
