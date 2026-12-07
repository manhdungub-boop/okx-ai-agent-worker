const DEMO_HEADER = "1";
const ORDER_PATH = "/api/v5/trade/order";
const ID = /^[A-Za-z0-9]{1,32}$/;
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const ROOT_KEYS = new Set([
  "instId", "tdMode", "clOrdId", "side", "ordType", "px", "sz",
  "attachAlgoOrds", "posSide"
]);
const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);

import { prepareOkxDemoSwapLimitOrder } from "./okx-demo-swap-order-payload.js";

function fail(code) { throw new Error(code); }
function nonempty(value) { return typeof value === "string" && value.trim().length > 0; }
function decimalString(value) {
  if (typeof value === "string") return DECIMAL.test(value) && /[1-9]/.test(value) ? value : null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const raw = String(value);
  if (!/[eE]/.test(raw)) return DECIMAL.test(raw) && /[1-9]/.test(raw) ? raw : null;
  const [mantissa, exponentText] = raw.toLowerCase().split("e");
  const exponent = Number(exponentText);
  if (!Number.isSafeInteger(exponent)) return null;
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = whole + fraction;
  const decimalIndex = whole.length + exponent;
  const expanded = decimalIndex <= 0
    ? "0." + "0".repeat(-decimalIndex) + digits
    : decimalIndex >= digits.length
      ? digits + "0".repeat(decimalIndex - digits.length)
      : digits.slice(0, decimalIndex) + "." + digits.slice(decimalIndex);
  return DECIMAL.test(expanded) && /[1-9]/.test(expanded) ? expanded : null;
}

function validateOrderBody(rawBody) {
  if (typeof rawBody !== "string" || rawBody.length < 2 || rawBody.length > 8192) {
    fail("OKX_DEMO_ORDER_BODY_INVALID");
  }
  let body;
  try { body = JSON.parse(rawBody); } catch { fail("OKX_DEMO_ORDER_BODY_INVALID"); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      JSON.stringify(body) !== rawBody ||
      Object.keys(body).some(key => !ROOT_KEYS.has(key))) {
    fail("OKX_DEMO_ORDER_BODY_NOT_CANONICAL");
  }
  if (!ALLOWED_INSTRUMENTS.has(body.instId) || body.tdMode !== "isolated" ||
      typeof body.clOrdId !== "string" || !ID.test(body.clOrdId) ||
      !["buy", "sell"].includes(body.side) || body.ordType !== "limit" ||
      typeof body.px !== "string" || !DECIMAL.test(body.px) || !/[1-9]/.test(body.px) ||
      typeof body.sz !== "string" || !DECIMAL.test(body.sz) || !/[1-9]/.test(body.sz) ||
      !/[1-9]/.test(body.sz)) fail("OKX_DEMO_ORDER_BODY_NOT_ALLOWED");
  if (body.posSide !== undefined &&
      !((body.posSide === "long" && body.side === "buy") ||
        (body.posSide === "short" && body.side === "sell"))) {
    fail("OKX_DEMO_POSITION_SIDE_INVALID");
  }
  if (!Array.isArray(body.attachAlgoOrds) || body.attachAlgoOrds.length !== 1) {
    fail("OKX_DEMO_PROTECTION_REQUIRED");
  }
  const algo = body.attachAlgoOrds[0];
  const algoKeys = new Set([
    "attachAlgoClOrdId", "tpTriggerPx", "tpTriggerPxType", "tpOrdPx",
    "slTriggerPx", "slTriggerPxType", "slOrdPx"
  ]);
  if (!algo || typeof algo !== "object" || Array.isArray(algo) ||
      Object.keys(algo).length !== algoKeys.size ||
      Object.keys(algo).some(key => !algoKeys.has(key)) ||
      typeof algo.attachAlgoClOrdId !== "string" || !ID.test(algo.attachAlgoClOrdId) ||
      algo.attachAlgoClOrdId === body.clOrdId ||
      typeof algo.tpTriggerPx !== "string" || !DECIMAL.test(algo.tpTriggerPx) || !/[1-9]/.test(algo.tpTriggerPx) ||
      typeof algo.slTriggerPx !== "string" || !DECIMAL.test(algo.slTriggerPx) || !/[1-9]/.test(algo.slTriggerPx) ||
      algo.tpTriggerPxType !== "mark" || algo.slTriggerPxType !== "mark" ||
      algo.tpOrdPx !== "-1" || algo.slOrdPx !== "-1") {
    fail("OKX_DEMO_PROTECTION_INVALID");
  }
  return body;
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Isolated Demo-only order signer. It signs exactly one fixed POST endpoint.
 * It never sends network requests and has no configurable host/path/method.
 * The caller must pass the exact serialized body returned by the validated
 * payload builder; returned body is the exact string covered by the signature.
 */
export function createOkxDemoOrderSigner({
  mode, writeEnabled, apiKey, secretKey, passphrase, signingAuthority, trustedPolicy,
  trustedMarketSnapshotProvider,
  cryptoProvider = globalThis.crypto,
  clock = () => Date.now()
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!signingAuthority || typeof signingAuthority !== "object") fail("SIGNING_AUTHORITY_REQUIRED");
  if (!trustedPolicy || !trustedPolicy.instrument || typeof trustedPolicy.instrument !== "object" ||
      !["net_mode","long_short_mode"].includes(trustedPolicy.positionMode) ||
      !(typeof trustedPolicy.maxNotionalUsdt === "string" || typeof trustedPolicy.maxNotionalUsdt === "number") ||
      !Number.isSafeInteger(trustedPolicy.maxMarketDataAgeMs) || trustedPolicy.maxMarketDataAgeMs < 1 ||
      trustedPolicy.maxMarketDataAgeMs > 60000 || typeof trustedMarketSnapshotProvider !== "function") {
    fail("TRUSTED_SIGNER_POLICY_REQUIRED");
  }
  // Snapshot policy at signer construction. Per-order callers cannot replace
  // instrument metadata, position mode, the notional ceiling, or the market source.
  const trustedInstrument = Object.freeze(structuredClone(trustedPolicy.instrument));
  const trustedPositionMode = trustedPolicy.positionMode;
  const trustedMaxNotionalUsdt = trustedPolicy.maxNotionalUsdt;
  const trustedMaxMarketDataAgeMs = trustedPolicy.maxMarketDataAgeMs;
  if (writeEnabled !== true) fail("DEMO_ORDER_WRITES_DISABLED");
  if (!nonempty(apiKey) || !nonempty(secretKey) || !nonempty(passphrase)) {
    fail("OKX_DEMO_CREDENTIALS_REQUIRED");
  }
  if (!cryptoProvider?.subtle ||
      typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.sign !== "function" ||
      typeof clock !== "function" || typeof btoa !== "function") {
    fail("WEB_CRYPTO_UNAVAILABLE");
  }

  async function signOrder({ method, path, body, proposal, authority } = {}) {
    if (authority !== signingAuthority) fail("SIGNING_AUTHORITY_REQUIRED");
    if (method !== "POST" || path !== ORDER_PATH) fail("OKX_DEMO_WRITE_PATH_NOT_ALLOWED");
    validateOrderBody(body);
    if (!proposal || typeof proposal !== "object") {
      fail("OKX_DEMO_BUILDER_CONTEXT_REQUIRED");
    }
    if (proposal.instrumentId !== trustedInstrument.instrumentId) {
      fail("TRUSTED_INSTRUMENT_MISMATCH");
    }
    const key = await cryptoProvider.subtle.importKey(
      "raw",
      new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const marketSnapshot = await trustedMarketSnapshotProvider(trustedInstrument.instrumentId);
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_CLOCK");
    if (!marketSnapshot || marketSnapshot.source !== "OKX_PUBLIC_REST" ||
        marketSnapshot.authenticated !== false ||
        marketSnapshot.instrumentId !== trustedInstrument.instrumentId ||
        !decimalString(marketSnapshot.markPrice) ||
        !Number.isSafeInteger(marketSnapshot.marketDataTimestamp) ||
        marketSnapshot.marketDataTimestamp > now ||
        now - marketSnapshot.marketDataTimestamp > trustedMaxMarketDataAgeMs) {
      fail("FRESH_PUBLIC_MARKET_SNAPSHOT_REQUIRED");
    }
    const trustedProposal = {
      ...proposal,
      markPrice:decimalString(marketSnapshot.markPrice),
      marketDataTimestamp:marketSnapshot.marketDataTimestamp
    };
    const rebuilt = prepareOkxDemoSwapLimitOrder({
      mode:"demo",positionMode:trustedPositionMode,proposal:trustedProposal,
      instrument:trustedInstrument,maxNotionalUsdt:trustedMaxNotionalUsdt
    });
    if (JSON.stringify(rebuilt.body) !== body) fail("OKX_DEMO_ORDER_BUILDER_MISMATCH");
    const timestamp = new Date(now).toISOString();
    const prehash = timestamp + "POST" + ORDER_PATH + body;
    const signature = await cryptoProvider.subtle.sign(
      "HMAC", key, new TextEncoder().encode(prehash)
    );
    return Object.freeze({
      method: "POST",
      path: ORDER_PATH,
      body,
      headers: Object.freeze({
        "OK-ACCESS-KEY": apiKey,
        "OK-ACCESS-SIGN": toBase64(new Uint8Array(signature)),
        "OK-ACCESS-TIMESTAMP": timestamp,
        "OK-ACCESS-PASSPHRASE": passphrase,
        "x-simulated-trading": DEMO_HEADER,
        "content-type": "application/json",
        accept: "application/json"
      }),
      mode: "demo",
      writeEnabled: true
    });
  }

  return Object.freeze({ mode: "demo", writeEnabled: true, signOrder });
}
