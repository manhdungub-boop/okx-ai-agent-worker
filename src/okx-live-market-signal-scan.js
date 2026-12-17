import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { createOkxLiveMarketSignalScanner } from "./okx-live-market-signal-scanner.js";

export async function runOkxLiveMarketSignalScan(fetchImpl = globalThis.fetch, clock = () => Date.now()) {
  const publicClient = createOkxPublicSwapClient({ fetchImpl, timeoutMs: 5000 });
  const scanner = createOkxLiveMarketSignalScanner({ publicClient, clock, bar: "5m", candleLimit: 100 });
  return scanner.scanAll();
}

export function createOkxLiveMarketSignalScanHandler({
  authenticateRequest, fetchImpl = globalThis.fetch, clock = () => Date.now()
} = {}) {
  if (typeof authenticateRequest !== "function" || typeof fetchImpl !== "function" || typeof clock !== "function") {
    throw new Error("INVALID_LIVE_MARKET_SIGNAL_HANDLER");
  }
  return async function handle(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/live/market/signals") return null;
    if (request.method !== "GET") return new Response(null, {
      status: 405, headers: { allow: "GET", "cache-control": "no-store", vary: "cookie" }
    });
    let auth = null;
    try { auth = await authenticateRequest(request); } catch { auth = null; }
    if (!auth || !Array.isArray(auth.roles) || !auth.roles.includes("reviewer")) return new Response(JSON.stringify({ error: "REVIEWER_AUTHENTICATION_REQUIRED" }), {
      status: 401, headers: {
        "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
        "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", vary: "cookie"
      }
    });
    try {
      const result = await runOkxLiveMarketSignalScan(fetchImpl, clock);
      return new Response(JSON.stringify(result), {
        status: 200, headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, max-age=0",
          "x-content-type-options": "nosniff"
        }
      });
    } catch {
      return new Response(JSON.stringify({ error: "LIVE_MARKET_SIGNAL_SCAN_UNAVAILABLE" }), {
        status: 503, headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, max-age=0",
          "x-content-type-options": "nosniff"
        }
      });
    }
  };
}
