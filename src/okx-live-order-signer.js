const ORDER_PATH = "/api/v5/trade/order";
const ID = /^[A-Za-z0-9]{1,32}$/;
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const ROOT_KEYS = new Set(["instId","tdMode","clOrdId","side","ordType","px","sz","attachAlgoOrds","posSide","stpMode"]);
function fail(code) { throw new Error(code); }
const nonempty = value => typeof value === "string" && value.trim().length > 0;
function positive(value) { return typeof value === "string" && DECIMAL.test(value) && /[1-9]/.test(value); }
function base64(bytes) { let out=""; for (const byte of bytes) out+=String.fromCharCode(byte); return btoa(out); }

/**
 * Isolated Live order signer. It can sign exactly one POST endpoint and has
 * no network, cancel, transfer, withdrawal, or arbitrary-path capability.
 * The caller must provide a trusted risk-approved body and an unforgeable
 * in-process signing authority. It is not wired to an HTTP route.
 */
export function createOkxLiveOrderSigner({
  mode, writeEnabled, apiKey, secretKey, passphrase, signingAuthority,
  cryptoProvider=globalThis.crypto, clock=()=>Date.now()
}={}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (writeEnabled !== true) fail("LIVE_ORDER_WRITES_DISABLED");
  if (!signingAuthority || typeof signingAuthority !== "object") fail("LIVE_SIGNING_AUTHORITY_REQUIRED");
  if (![apiKey,secretKey,passphrase].every(nonempty)) fail("OKX_LIVE_CREDENTIALS_REQUIRED");
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey!=="function" ||
      typeof cryptoProvider.subtle.sign!=="function" || typeof clock!=="function" || typeof btoa!=="function") {
    fail("WEB_CRYPTO_UNAVAILABLE");
  }
  async function signOrder({method,path,body,authority}={}) {
    if (authority !== signingAuthority) fail("LIVE_SIGNING_AUTHORITY_REQUIRED");
    if (method !== "POST" || path !== ORDER_PATH) fail("OKX_LIVE_WRITE_PATH_NOT_ALLOWED");
    if (typeof body !== "string" || body.length<2 || body.length>8192) fail("OKX_LIVE_ORDER_BODY_INVALID");
    let order;
    try { order=JSON.parse(body); } catch { fail("OKX_LIVE_ORDER_BODY_INVALID"); }
    if (!order || typeof order!=="object" || Array.isArray(order) ||
        JSON.stringify(order)!==body || Object.keys(order).some(key=>!ROOT_KEYS.has(key))) {
      fail("OKX_LIVE_ORDER_BODY_NOT_CANONICAL");
    }
    if (!INSTRUMENTS.has(order.instId) || order.tdMode!=="isolated" ||
        typeof order.clOrdId!=="string" || !ID.test(order.clOrdId) ||
        !["buy","sell"].includes(order.side) || !["limit","fok"].includes(order.ordType) ||
        (order.ordType === "fok" && order.stpMode !== "cancel_taker") ||
        (order.ordType === "limit" && order.stpMode !== undefined) ||
        !positive(order.px) || !positive(order.sz) ||
        (order.posSide!==undefined && !["long","short","net"].includes(order.posSide))) {
      fail("OKX_LIVE_ORDER_BODY_NOT_ALLOWED");
    }
    if (!Array.isArray(order.attachAlgoOrds) || order.attachAlgoOrds.length!==1) fail("OKX_LIVE_PROTECTION_REQUIRED");
    const algo=order.attachAlgoOrds[0];
    const algoKeys=new Set(["attachAlgoClOrdId","tpTriggerPx","tpTriggerPxType","tpOrdPx","slTriggerPx","slTriggerPxType","slOrdPx"]);
    if (!algo || typeof algo!=="object" || Array.isArray(algo) ||
        Object.keys(algo).length!==algoKeys.size || Object.keys(algo).some(key=>!algoKeys.has(key)) ||
        typeof algo.attachAlgoClOrdId!=="string" || !ID.test(algo.attachAlgoClOrdId) ||
        algo.attachAlgoClOrdId===order.clOrdId || !positive(algo.tpTriggerPx) || !positive(algo.slTriggerPx) ||
        algo.tpTriggerPxType!=="mark" || algo.slTriggerPxType!=="mark" ||
        algo.tpOrdPx!=="-1" || algo.slOrdPx!=="-1") fail("OKX_LIVE_PROTECTION_INVALID");
    if ((order.posSide==="long" && order.side!=="buy") || (order.posSide==="short" && order.side!=="sell")) {
      fail("OKX_LIVE_POSITION_SIDE_INVALID");
    }
    const now=clock();
    if (!Number.isSafeInteger(now) || now<=0) fail("INVALID_CLOCK");
    const timestamp=new Date(now).toISOString();
    const key=await cryptoProvider.subtle.importKey("raw",new TextEncoder().encode(secretKey),
      {name:"HMAC",hash:"SHA-256"},false,["sign"]);
    const signature=await cryptoProvider.subtle.sign("HMAC",key,
      new TextEncoder().encode(timestamp+"POST"+ORDER_PATH+body));
    return Object.freeze({
      method:"POST",path:ORDER_PATH,body,mode:"live",writeEnabled:true,
      headers:Object.freeze({
        "OK-ACCESS-KEY":apiKey,
        "OK-ACCESS-SIGN":base64(new Uint8Array(signature)),
        "OK-ACCESS-TIMESTAMP":timestamp,
        "OK-ACCESS-PASSPHRASE":passphrase,
        "content-type":"application/json",
        accept:"application/json"
      })
    });
  }
  return Object.freeze({mode:"live",writeEnabled:true,signOrder});
}
