const API_BASE = "https://www.okx.com";
const ALLOWED_PATHS = new Set([
  "/api/v5/account/balance",
  "/api/v5/account/config",
  "/api/v5/account/account-position-risk?instType=SWAP",
  "/api/v5/account/positions?instType=SWAP"
]);
const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const CLIENT_ID = /^[A-Za-z0-9]{1,32}$/;
function allowedPath(path) {
  if (ALLOWED_PATHS.has(path)) return true;
  if (typeof path !== "string" || !path.startsWith("/")) return false;
  let url;
  try { url = new URL(path, "https://readonly.invalid"); } catch { return false; }
  if (url.origin !== "https://readonly.invalid" || url.hash || url.username || url.password) return false;
  const entries = [...url.searchParams.entries()];
  if (url.pathname === "/api/v5/trade/orders-pending" && entries.length === 1) {
    const instTypes=url.searchParams.getAll("instType");
    return instTypes.length===1 && instTypes[0]==="SWAP" && entries[0][0]==="instType";
  }
  if (url.pathname === "/api/v5/trade/order" && entries.length === 2) {
    const instIds = url.searchParams.getAll("instId");
    const clOrdIds = url.searchParams.getAll("clOrdId");
    const ordIds = url.searchParams.getAll("ordId");
    const byClientId = clOrdIds.length === 1 && ordIds.length === 0 && CLIENT_ID.test(clOrdIds[0]);
    const byOrderId = ordIds.length === 1 && clOrdIds.length === 0 && /^\\d{1,24}$/.test(ordIds[0]);
    return instIds.length === 1 && ALLOWED_INSTRUMENTS.has(instIds[0]) &&
      (byClientId || byOrderId) &&
      entries.every(([key]) => key === "instId" || key === "clOrdId" || key === "ordId");
  }
  if (url.pathname === "/api/v5/trade/order-algo" && entries.length === 1) {
    const ids = url.searchParams.getAll("algoClOrdId");
    return ids.length === 1 && CLIENT_ID.test(ids[0]) && entries[0][0] === "algoClOrdId";
  }
  if (url.pathname === "/api/v5/account/leverage-info" && entries.length === 2) {
    const instIds = url.searchParams.getAll("instId");
    const modes = url.searchParams.getAll("mgnMode");
    return instIds.length === 1 && modes.length === 1 && ALLOWED_INSTRUMENTS.has(instIds[0]) &&
      modes[0] === "isolated" && entries.every(([key]) => key === "instId" || key === "mgnMode");
  }
  const validCursor = value => typeof value === "string" && /^\d{1,24}$/.test(value);
  const validLimit = value => typeof value === "string" && Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 100;
  if (url.pathname === "/api/v5/trade/fills-history" && (entries.length === 3 || entries.length === 4)) {
    const instTypes=url.searchParams.getAll("instType"), instIds=url.searchParams.getAll("instId"), limits=url.searchParams.getAll("limit"), afters=url.searchParams.getAll("after");
    return instTypes.length===1 && instTypes[0]==="SWAP" && instIds.length===1 && ALLOWED_INSTRUMENTS.has(instIds[0]) &&
      limits.length===1 && validLimit(limits[0]) && afters.length<=1 && (afters.length===0 || validCursor(afters[0])) &&
      entries.every(([key])=>["instType","instId","limit","after"].includes(key));
  }
  if (url.pathname === "/api/v5/account/bills-archive" && (entries.length === 6 || entries.length === 7)) {
    const values={}; for (const key of ["instType","instId","ccy","mgnMode","type","limit","after"]) values[key]=url.searchParams.getAll(key);
    return values.instType.length===1 && values.instType[0]==="SWAP" && values.instId.length===1 && ALLOWED_INSTRUMENTS.has(values.instId[0]) &&
      values.ccy.length===1 && values.ccy[0]==="USDT" && values.mgnMode.length===1 && values.mgnMode[0]==="isolated" &&
      values.type.length===1 && values.type[0]==="8" && values.limit.length===1 && validLimit(values.limit[0]) &&
      values.after.length<=1 && (values.after.length===0 || validCursor(values.after[0])) &&
      entries.every(([key])=>["instType","instId","ccy","mgnMode","type","limit","after"].includes(key));
  }
  return false;
}
function fail(code) { throw new Error(code); }
function validSecret(value) { return typeof value === "string" && value.trim().length > 0; }
function toBase64(bytes) { let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); }

/** Separate Live-account GET signer. Explicitly marks requests as production (0); no write signer. */
export function createOkxLiveReadOnlySigner({
  mode, readOnly, apiKey, secretKey, passphrase,
  cryptoProvider = globalThis.crypto, clock = () => Date.now()
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (readOnly !== true) fail("READ_ONLY_MODE_REQUIRED");
  if (![apiKey, secretKey, passphrase].every(validSecret)) fail("OKX_LIVE_CREDENTIALS_REQUIRED");
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.sign !== "function" || typeof clock !== "function" ||
      typeof btoa !== "function") {
    fail("WEB_CRYPTO_UNAVAILABLE");
  }
  async function signGet(requestPath) {
    if (typeof requestPath !== "string" || !allowedPath(requestPath)) {
      fail("OKX_LIVE_GET_PATH_NOT_ALLOWED");
    }
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_CLOCK");
    const timestamp = new Date(now).toISOString();
    const key = await cryptoProvider.subtle.importKey(
      "raw", new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const signature = await cryptoProvider.subtle.sign(
      "HMAC", key, new TextEncoder().encode(timestamp + "GET" + requestPath)
    );
    return Object.freeze({
      "OK-ACCESS-KEY": apiKey,
      "OK-ACCESS-SIGN": toBase64(new Uint8Array(signature)),
      "OK-ACCESS-TIMESTAMP": timestamp,
      "OK-ACCESS-PASSPHRASE": passphrase,
      "x-simulated-trading": "0",
      accept: "application/json"
    });
  }
  return Object.freeze({ signGet, mode: "live", readOnly: true });
}

export const OKX_LIVE_READ_ONLY_PATHS = Object.freeze([...ALLOWED_PATHS]);
