import { runOkxLiveMarketSignalScan } from "./okx-live-market-signal-scan.js";

function response(status, body = null) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === null ? {} : { "content-type": "application/json; charset=utf-8" }),
      "cache-control": "no-store",
      "pragma": "no-cache",
      "x-content-type-options": "nosniff"
    }
  });
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

/**
 * Private Preview-only signal scan entry point.
 * Uses public unauthenticated OKX market data and cannot access account or order APIs.
 */
export function createOkxLiveMarketSignalCronAuthHandler({ scan = runOkxLiveMarketSignalScan } = {}) {
  if (typeof scan !== "function") throw new Error("INVALID_LIVE_MARKET_SIGNAL_CRON_HANDLER");
  return async function handle(request, env) {
    if (request?.method !== "POST") return response(405);
    const expected = env?.OKX_LIVE_SIGNAL_CRON_TOKEN;
    const authorization = request.headers?.get?.("authorization") ?? "";
    const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (typeof expected !== "string" || expected.length < 40 || !constantTimeEqual(supplied, expected)) {
      return response(404);
    }
    if (env?.OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED !== "true" ||
        env?.OKX_LIVE_EXECUTION_SCOPE_ID !== "okx-live-execution-preview-v1") {
      return response(503);
    }
    try {
      const result = await scan();
      if (result?.mode !== "live" || result?.readOnly !== true ||
          result?.authenticated !== false || result?.ordersSubmitted !== false ||
          result?.executionEnabled !== false || !Array.isArray(result?.results)) {
        return response(503, { error: "LIVE_SIGNAL_SCAN_CONTRACT_INVALID" });
      }
      return response(200, result);
    } catch {
      return response(503, { error: "LIVE_MARKET_SIGNAL_SCAN_UNAVAILABLE" });
    }
  };
}
