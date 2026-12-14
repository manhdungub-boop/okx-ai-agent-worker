const CANCEL_PATH = "/api/v5/trade/cancel-order";
const ID = /^[A-Za-z0-9]{1,32}$/;
const ORDER_ID = /^\d{1,24}$/;
const INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const ROOT_KEYS = new Set(["instId", "ordId", "clOrdId"]);
function fail(code) { throw new Error(code); }
const nonempty = value => typeof value === "string" && value.trim().length > 0;
function toBase64(bytes) { let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); }
function validateBody(rawBody, proposal) {
  if (typeof rawBody !== "string" || rawBody.length < 2 || rawBody.length > 2048) fail("OKX_LIVE_CANCEL_BODY_INVALID");
  let body;
  try { body = JSON.parse(rawBody); } catch { fail("OKX_LIVE_CANCEL_BODY_INVALID"); }
  if (!body || typeof body !== "object" || Array.isArray(body) || JSON.stringify(body) !== rawBody ||
      Object.keys(body).length !== 3 || Object.keys(body).some(key => !ROOT_KEYS.has(key))) fail("OKX_LIVE_CANCEL_BODY_NOT_CANONICAL");
  if (!INSTRUMENTS.has(body.instId) || !ORDER_ID.test(body.ordId || "") || !ID.test(body.clOrdId || "") ||
      body.instId !== proposal?.instrumentId || body.ordId !== proposal?.exchangeOrderId ||
      body.clOrdId !== proposal?.clientOrderId) fail("OKX_LIVE_CANCEL_INTENT_MISMATCH");
  return body;
}

/** Live cancel-only signer. It signs only the fixed parent-order cancel endpoint. */
export function createOkxLiveCancelSigner({
  mode, cancelWriteEnabled, apiKey, secretKey, passphrase, signingAuthority,
  cryptoProvider = globalThis.crypto, clock = () => Date.now()
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (cancelWriteEnabled !== true) fail("LIVE_CANCEL_WRITES_DISABLED");
  if (!signingAuthority || typeof signingAuthority !== "object") fail("LIVE_CANCEL_SIGNING_AUTHORITY_REQUIRED");
  if (![apiKey, secretKey, passphrase].every(nonempty)) fail("OKX_LIVE_CREDENTIALS_REQUIRED");
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.sign !== "function" || typeof clock !== "function" || typeof btoa !== "function") {
    fail("WEB_CRYPTO_UNAVAILABLE");
  }
  async function signCancelOrder({ method, path, body, proposal, authority } = {}) {
    if (authority !== signingAuthority) fail("LIVE_CANCEL_SIGNING_AUTHORITY_REQUIRED");
    if (method !== "POST" || path !== CANCEL_PATH) fail("OKX_LIVE_CANCEL_PATH_NOT_ALLOWED");
    validateBody(body, proposal);
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_CLOCK");
    const timestamp = new Date(now).toISOString();
    const key = await cryptoProvider.subtle.importKey("raw", new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await cryptoProvider.subtle.sign("HMAC", key,
      new TextEncoder().encode(timestamp + "POST" + CANCEL_PATH + body));
    return Object.freeze({
      mode: "live", cancelWriteEnabled: true, method: "POST", path: CANCEL_PATH, body,
      headers: Object.freeze({
        "OK-ACCESS-KEY": apiKey,
        "OK-ACCESS-SIGN": toBase64(new Uint8Array(signature)),
        "OK-ACCESS-TIMESTAMP": timestamp,
        "OK-ACCESS-PASSPHRASE": passphrase,
        "content-type": "application/json",
        accept: "application/json"
      })
    });
  }
  return Object.freeze({ mode: "live", cancelWriteEnabled: true, signCancelOrder });
}
