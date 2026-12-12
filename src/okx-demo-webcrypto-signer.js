const DEMO_HEADER = "1";
const ALLOWED_GET_PATHS = new Set([
  "/api/v5/account/balance",
  "/api/v5/account/account-position-risk?instType=SWAP",
  "/api/v5/account/config",
  "/api/v5/account/positions?instType=SWAP&instId=BTC-USDT-SWAP,ETH-USDT-SWAP",
  "/api/v5/account/positions-history?instType=SWAP&instId=BTC-USDT-SWAP&limit=100",
  "/api/v5/account/positions-history?instType=SWAP&instId=ETH-USDT-SWAP&limit=100"
]);

function fail(code) { throw new Error(code); }
function allowedGetPath(value) {
  if (ALLOWED_GET_PATHS.has(value)) return true;
  if (typeof value !== "string") return false;
  const orderPrefix = "/api/v5/trade/order?instId=";
  const algoPrefix = "/api/v5/trade/order-algo?algoClOrdId=";
  const leveragePrefix = "/api/v5/account/leverage-info?instId=";
  return (value.startsWith(orderPrefix) &&
      /^(?:BTC-USDT-SWAP|ETH-USDT-SWAP)&clOrdId=[A-Za-z0-9]{1,32}$/.test(value.slice(orderPrefix.length))) ||
    (value.startsWith(orderPrefix) &&
      /^(?:BTC-USDT-SWAP|ETH-USDT-SWAP)&ordId=\\d{1,24}$/.test(value.slice(orderPrefix.length))) ||
    (value.startsWith(algoPrefix) &&
      /^[A-Za-z0-9]{1,32}$/.test(value.slice(algoPrefix.length))) ||
    (value.startsWith(leveragePrefix) &&
      /^(?:BTC-USDT-SWAP|ETH-USDT-SWAP)&mgnMode=isolated$/.test(value.slice(leveragePrefix.length))) ||
    allowedHistoryPath(value,"/api/v5/trade/fills-history", {instType:"SWAP"}, true) &&
      (new URLSearchParams(value.slice(value.indexOf("?")+1)).get("instId")==="BTC-USDT-SWAP" ||
       new URLSearchParams(value.slice(value.indexOf("?")+1)).get("instId")==="ETH-USDT-SWAP") ||
    allowedHistoryPath(value,"/api/v5/account/bills-archive", {instType:"SWAP",ccy:"USDT",mgnMode:"isolated",ctType:"linear",type:"8"}) &&
      (new URLSearchParams(value.slice(value.indexOf("?")+1)).get("instId")==="BTC-USDT-SWAP" ||
       new URLSearchParams(value.slice(value.indexOf("?")+1)).get("instId")==="ETH-USDT-SWAP") ||
    allowedAlgoHistoryPath(value);
}
function allowedAlgoHistoryPath(value) {
  const path="/api/v5/trade/orders-algo-history";
  if(typeof value!=="string")return false;
  const q=value.indexOf("?");
  if(q<0||value.slice(0,q)!==path)return false;
  const query=value.slice(q+1),params=new URLSearchParams(query);
  if(!query||params.toString()!==query)return false;
  const entries=[...params.entries()],seen=new Set();
  for(const [key] of entries){if(seen.has(key))return false;seen.add(key);}
  const allowed=new Set(["instType","instId","ordType","state","limit","after","before"]);
  if(entries.some(([key])=>!allowed.has(key)))return false;
  if(params.get("instType")!=="SWAP"||
    !["BTC-USDT-SWAP","ETH-USDT-SWAP"].includes(params.get("instId"))||
    !["conditional","oco"].includes(params.get("ordType"))||
    !["effective","canceled","order_failed","partially_failed"].includes(params.get("state"))||
    !/^(?:[1-9]|[1-9][0-9]|100)$/.test(params.get("limit")||""))return false;
  const after=params.get("after"),before=params.get("before");
  if(after!==null&&!/^\\d{13}$/.test(after))return false;
  if(before!==null&&!/^\\d{13}$/.test(before))return false;
  if(after!==null&&before!==null&&Number(after)>=Number(before))return false;
  return true;
}

function validSecret(value) { return typeof value === "string" && value.trim().length > 0; }
function allowedHistoryPath(value,path,fixedKeys,allowOrdId=false){
  if(typeof value!=="string")return false;
  const q=value.indexOf("?");
  if(q<0||value.slice(0,q)!==path)return false;
  const query=value.slice(q+1),params=new URLSearchParams(query);
  if(!query||params.toString()!==query)return false;
  const entries=[...params.entries()],seen=new Set();
  for(const [key] of entries){if(seen.has(key))return false;seen.add(key);}
  const allowed=new Set([...Object.keys(fixedKeys),"instId","limit","after",...(allowOrdId?["ordId"]:[])]);
  if(entries.some(([key])=>!allowed.has(key)))return false;
  for(const [key,expected] of Object.entries(fixedKeys))if(params.get(key)!==expected)return false;
  const limit=params.get("limit");
  if(!limit||!/^(?:[1-9]|[1-9][0-9]|100)$/.test(limit))return false;
  const after=params.get("after");
  if(after!==null&&!/^\d{1,24}$/.test(after))return false;
  const ordId=params.get("ordId");
  return ordId===null||allowOrdId&&/^\d{1,24}$/.test(ordId);
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Workers-Web-Crypto implementation of OKX Demo GET request signing.
 * This signs two account snapshot endpoints plus fixed, parameter-validated read-only parent/algo order lookups. It has no order/write signing surface.
 */
export function createOkxDemoWebCryptoSigner({
  mode, readOnly, apiKey, secretKey, passphrase,
  cryptoProvider = globalThis.crypto,
  clock = () => Date.now()
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (readOnly !== true) fail("READ_ONLY_MODE_REQUIRED");
  if (!validSecret(apiKey) || !validSecret(secretKey) || !validSecret(passphrase)) {
    fail("OKX_DEMO_CREDENTIALS_REQUIRED");
  }
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.sign !== "function" || typeof clock !== "function" ||
      typeof btoa !== "function") {
    fail("WEB_CRYPTO_UNAVAILABLE");
  }

  async function signGet(requestPath) {
    if (typeof requestPath !== "string" || !allowedGetPath(requestPath)) {
      fail("OKX_DEMO_GET_PATH_NOT_ALLOWED");
    }
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_CLOCK");
    const timestamp = new Date(now).toISOString();
    const prehash = timestamp + "GET" + requestPath;
    const key = await cryptoProvider.subtle.importKey(
      "raw",
      new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const signature = await cryptoProvider.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(prehash)
    );
    return Object.freeze({
      "OK-ACCESS-KEY": apiKey,
      "OK-ACCESS-SIGN": toBase64(new Uint8Array(signature)),
      "OK-ACCESS-TIMESTAMP": timestamp,
      "OK-ACCESS-PASSPHRASE": passphrase,
      "x-simulated-trading": DEMO_HEADER,
      accept: "application/json"
    });
  }

  return Object.freeze({ signGet, mode: "demo", readOnly: true });
}
