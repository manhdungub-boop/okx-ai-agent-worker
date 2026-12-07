const DEMO_HEADER = "1";
const CANCEL_PATH = "/api/v5/trade/cancel-order";
const ID = /^[A-Za-z0-9]{1,32}$/;
const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const ROOT_KEYS = new Set(["instId", "clOrdId", "ordId"]);

function fail(code) { throw new Error(code); }
function nonempty(value) { return typeof value === "string" && value.trim().length > 0; }

function validateCancelBody(rawBody, proposal) {
  if (typeof rawBody !== "string" || rawBody.length < 2 || rawBody.length > 2048) {
    fail("OKX_DEMO_CANCEL_BODY_INVALID");
  }
  let body;
  try { body = JSON.parse(rawBody); } catch { fail("OKX_DEMO_CANCEL_BODY_INVALID"); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      JSON.stringify(body) !== rawBody ||
      Object.keys(body).some(key => !ROOT_KEYS.has(key))) {
    fail("OKX_DEMO_CANCEL_BODY_NOT_CANONICAL");
  }
  if (!ALLOWED_INSTRUMENTS.has(body.instId) ||
      typeof body.clOrdId !== "string" || !ID.test(body.clOrdId) ||
      body.clOrdId !== proposal?.clientOrderId ||
      (body.ordId !== undefined &&
        (typeof body.ordId !== "string" || !/^\\d{1,32}$/.test(body.ordId) ||
         body.ordId !== proposal?.exchangeOrderId))) {
    fail("OKX_DEMO_CANCEL_BODY_NOT_ALLOWED");
  }
  if (proposal?.instrumentId !== body.instId ||
      (proposal?.exchangeOrderId !== undefined && proposal.exchangeOrderId !== null &&
       body.ordId !== proposal.exchangeOrderId)) {
    fail("OKX_DEMO_CANCEL_INTENT_MISMATCH");
  }
  return body;
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Demo-only cancel signer. It can sign exactly one fixed cancel endpoint.
 * It does not perform network I/O and cannot sign order placement, amend,
 * transfer, withdrawal, or arbitrary exchange requests.
 */
export function createOkxDemoCancelSigner({
  mode, writeEnabled, apiKey, secretKey, passphrase, signingAuthority,
  cryptoProvider = globalThis.crypto, clock = () => Date.now()
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (writeEnabled !== true) fail("DEMO_ORDER_WRITES_DISABLED");
  if (!signingAuthority || typeof signingAuthority !== "object") fail("SIGNING_AUTHORITY_REQUIRED");
  if (!nonempty(apiKey) || !nonempty(secretKey) || !nonempty(passphrase)) {
    fail("OKX_DEMO_CREDENTIALS_REQUIRED");
  }
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.sign !== "function" || typeof clock !== "function" ||
      typeof btoa !== "function") fail("WEB_CRYPTO_UNAVAILABLE");

  async function signCancelOrder({ method, path, body, proposal, authority } = {}) {
    if (authority !== signingAuthority) fail("SIGNING_AUTHORITY_REQUIRED");
    if (method !== "POST" || path !== CANCEL_PATH) fail("OKX_DEMO_CANCEL_PATH_NOT_ALLOWED");
    if (!proposal || typeof proposal !== "object") fail("OKX_DEMO_CANCEL_INTENT_REQUIRED");
    validateCancelBody(body, proposal);

    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_CLOCK");
    const timestamp = new Date(now).toISOString();
    const key = await cryptoProvider.subtle.importKey(
      "raw", new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const signature = await cryptoProvider.subtle.sign(
      "HMAC", key, new TextEncoder().encode(timestamp + "POST" + CANCEL_PATH + body)
    );
    return Object.freeze({
      method: "POST", path: CANCEL_PATH, body, mode: "demo", writeEnabled: true,
      headers: Object.freeze({
        "OK-ACCESS-KEY": apiKey,
        "OK-ACCESS-SIGN": toBase64(new Uint8Array(signature)),
        "OK-ACCESS-TIMESTAMP": timestamp,
        "OK-ACCESS-PASSPHRASE": passphrase,
        "x-simulated-trading": DEMO_HEADER,
        "content-type": "application/json",
        accept: "application/json"
      })
    });
  }

  return Object.freeze({ mode: "demo", writeEnabled: true, signCancelOrder });
}
