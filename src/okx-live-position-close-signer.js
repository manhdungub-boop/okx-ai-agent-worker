const CLOSE_POSITION_PATH = "/api/v5/trade/close-position";
const ID = /^[A-Za-z0-9]{1,32}$/;
const INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const ROOT_KEYS = new Set(["instId", "mgnMode", "posSide", "autoCxl", "clOrdId"]);

function fail(code) { throw new Error(code); }
const nonempty = value => typeof value === "string" && value.trim().length > 0;
function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function validateBody(rawBody, position) {
  if (typeof rawBody !== "string" || rawBody.length < 2 || rawBody.length > 2048) {
    fail("OKX_LIVE_POSITION_CLOSE_BODY_INVALID");
  }
  let body;
  try { body = JSON.parse(rawBody); } catch { fail("OKX_LIVE_POSITION_CLOSE_BODY_INVALID"); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      JSON.stringify(body) !== rawBody || Object.keys(body).length !== ROOT_KEYS.size ||
      Object.keys(body).some(key => !ROOT_KEYS.has(key))) {
    fail("OKX_LIVE_POSITION_CLOSE_BODY_NOT_CANONICAL");
  }
  if (!INSTRUMENTS.has(body.instId) || body.mgnMode !== "isolated" ||
      !["long", "short"].includes(body.posSide) || body.autoCxl !== false ||
      typeof body.clOrdId !== "string" || !ID.test(body.clOrdId)) {
    fail("OKX_LIVE_POSITION_CLOSE_BODY_NOT_ALLOWED");
  }
  if (!position || body.instId !== position.instrumentId ||
      body.mgnMode !== position.marginMode || body.posSide !== position.positionSide ||
      body.clOrdId !== position.closeClientOrderId) {
    fail("OKX_LIVE_POSITION_CLOSE_POSITION_MISMATCH");
  }
  return body;
}

/**
 * Dedicated signer for one fixed Live full-position close endpoint.
 * It does not choose a position, create a close request, perform I/O, or
 * expose a regional hostname. A separately reviewed client must construct
 * the exact body from a fresh, independently verified position snapshot.
 */
export function createOkxLivePositionCloseSigner({
  mode, positionCloseWriteEnabled, apiKey, secretKey, passphrase,
  signingAuthority, cryptoProvider = globalThis.crypto, clock = () => Date.now()
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (positionCloseWriteEnabled !== true) fail("LIVE_POSITION_CLOSE_WRITES_DISABLED");
  if (!signingAuthority || typeof signingAuthority !== "object") {
    fail("LIVE_POSITION_CLOSE_SIGNING_AUTHORITY_REQUIRED");
  }
  if (![apiKey, secretKey, passphrase].every(nonempty)) fail("OKX_LIVE_CREDENTIALS_REQUIRED");
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.sign !== "function" || typeof clock !== "function" ||
      typeof btoa !== "function") fail("WEB_CRYPTO_UNAVAILABLE");

  async function signPositionClose({ method, path, body, position, authority } = {}) {
    if (authority !== signingAuthority) fail("LIVE_POSITION_CLOSE_SIGNING_AUTHORITY_REQUIRED");
    if (method !== "POST" || path !== CLOSE_POSITION_PATH) {
      fail("OKX_LIVE_POSITION_CLOSE_PATH_NOT_ALLOWED");
    }
    validateBody(body, position);
    const now = clock();
    // Date accepts a narrower range than Number.isSafeInteger. Reject out-of-range
    // values explicitly so a malformed clock fails closed with a stable error.
    if (!Number.isSafeInteger(now) || now <= 0 || now > 8_640_000_000_000_000) {
      fail("INVALID_CLOCK");
    }
    const timestamp = new Date(now).toISOString();
    const key = await cryptoProvider.subtle.importKey("raw", new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await cryptoProvider.subtle.sign("HMAC", key,
      new TextEncoder().encode(timestamp + "POST" + CLOSE_POSITION_PATH + body));
    return Object.freeze({
      mode: "live",
      positionCloseWriteEnabled: true,
      method: "POST",
      path: CLOSE_POSITION_PATH,
      body,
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

  return Object.freeze({ mode: "live", positionCloseWriteEnabled: true, signPositionClose });
}
