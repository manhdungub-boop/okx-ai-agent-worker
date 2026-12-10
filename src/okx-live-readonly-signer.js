const API_BASE = "https://www.okx.com";
const ALLOWED_PATHS = new Set([
  "/api/v5/account/balance",
  "/api/v5/account/config",
  "/api/v5/account/account-position-risk?instType=SWAP",
  "/api/v5/account/positions?instType=SWAP"
]);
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
    if (typeof requestPath !== "string" || !ALLOWED_PATHS.has(requestPath)) {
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
