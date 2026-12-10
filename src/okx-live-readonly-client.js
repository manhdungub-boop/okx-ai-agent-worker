const API_BASES = Object.freeze(["https://openapi.okx.com", "https://www.okx.com"]);
const API_HOSTS = new Set(["openapi.okx.com", "www.okx.com"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_RESPONSE_BYTES = 256 * 1024;
function fail(code) { throw new Error(code); }
async function readBoundedBytes(response) {
  const reader = response?.body?.getReader?.();
  if (!reader) return new Uint8Array(0);
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch { /* Preserve the size-limit failure. */ }
        fail("OKX_LIVE_RESPONSE_TOO_LARGE");
      }
      chunks.push(chunk);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* A cancelled stream may already be released. */ }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
async function readJson(response) {
  if (!response || response.status !== 200 || response.ok !== true) {
    const status = Number(response?.status);
    let upstreamCode = null;
    const errorType = response?.headers?.get?.("content-type") ?? "";
    const errorLength = response?.headers?.get?.("content-length");
    const boundedLength = errorLength === null || errorLength === undefined ||
      (Number.isSafeInteger(Number(errorLength)) && Number(errorLength) >= 0 && Number(errorLength) <= MAX_RESPONSE_BYTES);
    if (boundedLength && /^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(errorType)) {
      try {
        const errorBytes = await readBoundedBytes(response);
        if (errorBytes.byteLength <= MAX_RESPONSE_BYTES) {
          const errorBody = JSON.parse(new TextDecoder().decode(errorBytes));
          if (typeof errorBody?.code === "string" && /^[0-9]{5}$/.test(errorBody.code)) upstreamCode = errorBody.code;
        }
      } catch { /* Keep the HTTP diagnostic if the upstream error body is malformed. */ }
    }
    const suffix = upstreamCode ? `_UPSTREAM_${upstreamCode}` : "";
    fail(Number.isInteger(status) && status >= 100 && status <= 599 ? `OKX_LIVE_HTTP_ERROR_${status}${suffix}` : "OKX_LIVE_HTTP_ERROR");
  }
  const type = response.headers?.get?.("content-type") ?? "";
  if (!/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(type)) fail("OKX_LIVE_CONTENT_TYPE_INVALID");
  const length = response.headers?.get?.("content-length");
  if (length !== null && length !== undefined && (!Number.isSafeInteger(Number(length)) || Number(length) < 0 || Number(length) > MAX_RESPONSE_BYTES)) fail("OKX_LIVE_RESPONSE_TOO_LARGE");
  const bytes = await readBoundedBytes(response);
  let body;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { fail("OKX_LIVE_JSON_INVALID"); }
  if (!body || typeof body.code !== "string" || !Array.isArray(body.data)) fail("OKX_LIVE_RESPONSE_SHAPE_INVALID");
  if (body.code !== "0") {
    const upstreamCode = /^[0-9]{5}$/.test(body.code) ? body.code : "UNKNOWN";
    fail(`OKX_LIVE_API_ERROR_${upstreamCode}`);
  }
  return body.data;
}

/**
 * Follow at most one HTTPS redirect, and only between OKX's two documented
 * Global REST hosts. The signed path must remain byte-for-byte identical.
 * This avoids forwarding private OKX authentication headers to an arbitrary host.
 */
async function fetchAllowlistedOkxRedirects(fetchImpl, initialUrl, requestPath, headers, signal) {
  let target = new URL(initialUrl);
  for (let redirects = 0; redirects <= 1; redirects += 1) {
    const response = await fetchImpl(target.toString(), {
      method: "GET", headers, redirect: "manual", signal
    });
    if (!REDIRECT_STATUSES.has(response?.status)) return response;
    const location = response.headers?.get?.("location");
    if (!location) fail("OKX_LIVE_REDIRECT_LOCATION_MISSING");
    let next;
    try { next = new URL(location, target); } catch { fail("OKX_LIVE_REDIRECT_REJECTED"); }
    const nextPath = next.pathname + next.search;
    if (next.protocol !== "https:" || !API_HOSTS.has(next.hostname) ||
        (next.port && next.port !== "443") || next.username || next.password ||
        next.hash || nextPath !== requestPath) {
      fail("OKX_LIVE_REDIRECT_REJECTED");
    }
    if (redirects === 1) fail("OKX_LIVE_REDIRECT_LIMIT");
    target = next;
  }
  fail("OKX_LIVE_REDIRECT_LIMIT");
}

/** Read-only Live account adapter. Exposes only fixed GET account snapshots. */
export function createOkxLiveReadOnlyClient({ mode, readOnly, signer, fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (readOnly !== true || signer?.mode !== "live" || signer?.readOnly !== true || typeof signer.signGet !== "function") fail("READ_ONLY_MODE_REQUIRED");
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) fail("INVALID_OKX_LIVE_CLIENT_CONFIGURATION");
  async function get(path) {
    let headers;
    try { headers = await signer.signGet(path); }
    catch { fail("OKX_LIVE_SIGNING_FAILED"); }
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("OKX_REQUEST_TIMEOUT")); }, timeoutMs); });
      const request = (async () => {
        for (let index = 0; index < API_BASES.length; index += 1) {
          try {
            const response = await fetchAllowlistedOkxRedirects(fetchImpl, API_BASES[index] + path, path, headers, controller.signal);
            return await readJson(response);
          } catch (error) {
            if (error?.name === "TypeError" && index < API_BASES.length - 1) continue;
            if (error?.name === "TypeError") fail("OKX_LIVE_FETCH_NETWORK_ERROR");
            if (error?.name === "AbortError") fail("OKX_LIVE_FETCH_ABORTED");
            if (error instanceof Error && /^[A-Z0-9_]{1,64}$/.test(error.message)) throw error;
            fail("OKX_LIVE_FETCH_FAILED");
          }
        }
        fail("OKX_LIVE_FETCH_NETWORK_ERROR");
      })();
      return Object.freeze({ source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true, data: await Promise.race([request, timeout]) });
    } finally { clearTimeout(timer); }
  }
  return Object.freeze({
    mode: "live", readOnly: true,
    getBalance: () => get("/api/v5/account/balance"),
    getAccountConfig: () => get("/api/v5/account/config"),
    getAccountPositionRisk: () => get("/api/v5/account/account-position-risk?instType=SWAP"),
    // OKX accepts one instId per request. Omitting instId returns all SWAP positions.
    getPositions: () => get("/api/v5/account/positions?instType=SWAP"),
    getPendingOrders: () => get("/api/v5/trade/orders-pending?instType=SWAP"),
    getOrderByClientId: (instId, clOrdId) => {
      if (!new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]).has(instId) || typeof clOrdId !== "string" || !/^[A-Za-z0-9]{1,32}$/.test(clOrdId)) fail("INVALID_LIVE_ORDER_LOOKUP");
      const query = new URLSearchParams({ instId, clOrdId });
      return get("/api/v5/trade/order?" + query.toString());
    },
    getOrderById: (instId, ordId) => {
      if (!new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]).has(instId) || typeof ordId !== "string" || !/^\d{1,24}$/.test(ordId)) fail("INVALID_LIVE_ORDER_LOOKUP");
      const query = new URLSearchParams({ instId, ordId });
      return get("/api/v5/trade/order?" + query.toString());
    },
    getAlgoOrderByClientId: algoClOrdId => {
      if (typeof algoClOrdId !== "string" || !/^[A-Za-z0-9]{1,32}$/.test(algoClOrdId)) fail("INVALID_LIVE_ALGO_LOOKUP");
      const query = new URLSearchParams({ algoClOrdId });
      return get("/api/v5/trade/order-algo?" + query.toString());
    },
    getLeverageInfo: instId => {
      if (!new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]).has(instId)) fail("INVALID_LIVE_LEVERAGE_LOOKUP");
      const query = new URLSearchParams({ instId, mgnMode: "isolated" });
      return get("/api/v5/account/leverage-info?" + query.toString());
    },
    getFillsHistory: ({ instId, after, limit = 100 } = {}) => {
      if (!new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]).has(instId) ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
          (after !== undefined && (typeof after !== "string" || !/^\d{1,24}$/.test(after)))) fail("INVALID_LIVE_FILLS_HISTORY_QUERY");
      const query = new URLSearchParams({ instType: "SWAP", instId, ...(after === undefined ? {} : { after }), limit: String(limit) });
      return get("/api/v5/trade/fills-history?" + query.toString());
    },
    getFundingBillsHistory: ({ instId, after, limit = 100 } = {}) => {
      if (!new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]).has(instId) ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
          (after !== undefined && (typeof after !== "string" || !/^\d{1,24}$/.test(after)))) fail("INVALID_LIVE_FUNDING_HISTORY_QUERY");
      const query = new URLSearchParams({ instType: "SWAP", instId, ccy: "USDT", mgnMode: "isolated", type: "8", ...(after === undefined ? {} : { after }), limit: String(limit) });
      return get("/api/v5/account/bills-archive?" + query.toString());
    }
  });
}