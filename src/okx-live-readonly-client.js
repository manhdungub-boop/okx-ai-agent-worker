const API_BASES = Object.freeze(["https://openapi.okx.com", "https://www.okx.com"]);
const MAX_RESPONSE_BYTES = 256 * 1024;
function fail(code) { throw new Error(code); }
async function readJson(response) {
  if (!response || response.status !== 200 || response.ok !== true) {
    const status = Number(response?.status);
    fail(Number.isInteger(status) && status >= 100 && status <= 599 ? `OKX_LIVE_HTTP_ERROR_${status}` : "OKX_LIVE_HTTP_ERROR");
  }
  const type = response.headers?.get?.("content-type") ?? "";
  if (!/^application\\/(?:[a-z0-9.+-]*\\+)?json(?:\\s*;|$)/i.test(type)) fail("OKX_LIVE_CONTENT_TYPE_INVALID");
  const length = response.headers?.get?.("content-length");
  if (length !== null && length !== undefined && (!Number.isSafeInteger(Number(length)) || Number(length) < 0 || Number(length) > MAX_RESPONSE_BYTES)) fail("OKX_LIVE_RESPONSE_TOO_LARGE");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_LIVE_RESPONSE_TOO_LARGE");
  let body;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { fail("OKX_LIVE_JSON_INVALID"); }
  if (!body || typeof body.code !== "string" || !Array.isArray(body.data)) fail("OKX_LIVE_RESPONSE_SHAPE_INVALID");
  if (body.code !== "0") {
    const upstreamCode = /^[0-9]{5}$/.test(body.code) ? body.code : "UNKNOWN";
    fail(`OKX_LIVE_API_ERROR_${upstreamCode}`);
  }
  return body.data;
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
        let response;
        for (let index = 0; index < API_BASES.length; index += 1) {
          try {
            response = await fetchImpl(API_BASES[index] + path, { method: "GET", headers, redirect: "error", signal: controller.signal });
            break;
          } catch (error) {
            if (error?.name === "TypeError" && index < API_BASES.length - 1) continue;
            if (error?.name === "TypeError") fail("OKX_LIVE_FETCH_NETWORK_ERROR");
            if (error?.name === "AbortError") fail("OKX_LIVE_FETCH_ABORTED");
            fail("OKX_LIVE_FETCH_FAILED");
          }
        }
        return await readJson(response);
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
    getPositions: () => get("/api/v5/account/positions?instType=SWAP")
  });
}
