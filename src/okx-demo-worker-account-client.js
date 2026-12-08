const API_BASE = "https://openapi.okx.com";
const MAX_RESPONSE_BYTES = 256 * 1024;
const ENDPOINTS = Object.freeze({
  balance: "/api/v5/account/balance",
  accountPositionRisk: "/api/v5/account/account-position-risk?instType=SWAP",
  accountConfig: "/api/v5/account/config",
  positions: "/api/v5/account/positions?instType=SWAP&instId=BTC-USDT-SWAP,ETH-USDT-SWAP"
});
const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
const CLIENT_ID = /^[A-Za-z0-9]{1,32}$/;
const ALLOWED_REDIRECT_HOSTS = new Set(["openapi.okx.com","www.okx.com","us.okx.com","eea.okx.com","tr.okx.com"]);

function fail(code) { throw new Error(code); }

async function readJsonResponse(response) {
  if (!response || !Number.isInteger(response.status)) fail("OKX_DEMO_HTTP_ERROR");
  const contentLength = response.headers?.get?.("content-length");
  if (response.status !== 200 || response.ok !== true) {
    let code = "UNKNOWN";
    const length = contentLength === null || contentLength === undefined ? null : Number(contentLength);
    if (length === null || (Number.isSafeInteger(length) && length >= 0 && length <= MAX_RESPONSE_BYTES)) {
      try {
        const bytes = new Uint8Array(await response.arrayBuffer());
        const contentType = response.headers?.get?.("content-type") ?? "";
        if (bytes.byteLength <= MAX_RESPONSE_BYTES &&
            /^application\\/(?:[a-z0-9.+-]+\\+)?json(?:\\s*;|$)/i.test(contentType)) {
          const body = JSON.parse(new TextDecoder().decode(bytes));
          if (typeof body?.code === "string" && /^\\d{5}$/.test(body.code)) code = body.code;
        }
      } catch {
        // Non-200 bodies are optional diagnostics; preserve the HTTP status safely.
      }
    }
    fail("OKX_DEMO_HTTP_STATUS_" + response.status + "_API_CODE_" + code);
  }
  if (contentLength !== null && contentLength !== undefined) {
    const length = Number(contentLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) {
      fail("OKX_DEMO_RESPONSE_TOO_LARGE");
    }
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_DEMO_RESPONSE_TOO_LARGE");
  const contentType = response.headers?.get?.("content-type") ?? "";
  if (!/^application\\/(?:[a-z0-9.+-]+\\+)?json(?:\\s*;|$)/i.test(contentType)) {
    fail("OKX_DEMO_CONTENT_TYPE_INVALID");
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    fail("OKX_DEMO_JSON_INVALID");
  }
  if (body?.code !== "0" || !Array.isArray(body.data)) {
    const code = typeof body?.code === "string" && /^\\d{5}$/.test(body.code) ? body.code : "UNKNOWN";
    fail("OKX_DEMO_API_CODE_" + code);
  }
  return body.data;
}

/**
 * Workers-compatible, Demo-only private account adapter.
 * The signer itself exposes only fixed GET paths; this client has no write API.
 */
export function createOkxDemoWorkerAccountClient({
  mode, readOnly, signer, fetchImpl = globalThis.fetch, timeoutMs = 5000
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (readOnly !== true) fail("READ_ONLY_MODE_REQUIRED");
  if (!signer || signer.mode !== "demo" || signer.readOnly !== true ||
      typeof signer.signGet !== "function" || typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail("INVALID_OKX_DEMO_WORKER_CLIENT_CONFIGURATION");
  }

  async function get(path) {
    let headers;
    try { headers = await signer.signGet(path); }
    catch { fail("OKX_DEMO_SIGNING_FAILED"); }
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("OKX_DEMO_REQUEST_TIMEOUT"));
        }, timeoutMs);
      });
      // Keep the timeout active through response-body consumption and JSON parsing,
      // not merely until fetch() returns the response headers.
      const operation = (async () => {
        let response;
        try {
          response = await fetchImpl(API_BASE + path, {
            method: "GET",
            headers,
            // Inspect redirects without following them or forwarding private API headers.
            redirect: "manual",
            signal: controller.signal
          });
        } catch {
          fail(controller.signal.aborted ? "OKX_DEMO_REQUEST_TIMEOUT" : "OKX_DEMO_FETCH_FAILED");
        }
        if (response && response.status >= 300 && response.status < 400) {
          const location = response.headers?.get?.("location");
          if (!location) fail("OKX_DEMO_REDIRECT_LOCATION_MISSING");
          let target;
          try { target = new URL(location, API_BASE); }
          catch { fail("OKX_DEMO_REDIRECT_BLOCKED"); }
          if (target.protocol !== "https:" || !ALLOWED_REDIRECT_HOSTS.has(target.hostname)) {
            fail("OKX_DEMO_REDIRECT_BLOCKED");
          }
          // Report only the official destination hostname; never expose path or query.
          fail("OKX_DEMO_REDIRECT_STATUS_" + response.status + "_HOST_" + target.hostname);
        }
        return await readJsonResponse(response);
      })();
      return await Promise.race([operation, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  const tagged = data => Object.freeze({
    source: "OKX_DEMO_PRIVATE_REST", mode: "demo", readOnly: true, data
  });

  async function getPositions() {
    const data = await get(ENDPOINTS.positions);
    if (data.some(row => !row || row.instType !== "SWAP" || !ALLOWED_INSTRUMENTS.has(row.instId))) {
      fail("OKX_DEMO_POSITIONS_INVALID");
    }
    return tagged(data);
  }
  function validateHistoryQuery({instId,after,limit}) {
    if(!ALLOWED_INSTRUMENTS.has(instId))fail("INSTRUMENT_NOT_ALLOWED");
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail("INVALID_HISTORY_LIMIT");
    if(after!==undefined&&(typeof after!=="string"||!/^\d{1,24}$/.test(after)))fail("INVALID_HISTORY_CURSOR");
  }
  async function getFillsHistory({instId,ordId,after,limit=100}={}) {
    validateHistoryQuery({instId,after,limit});
    if(ordId!==undefined&&(typeof ordId!=="string"||!/^\d{1,24}$/.test(ordId)))fail("INVALID_HISTORY_ORDER_ID");
    const params=new URLSearchParams({instType:"SWAP",instId,limit:String(limit)});
    if(ordId!==undefined)params.set("ordId",ordId);
    if(after!==undefined)params.set("after",after);
    const data=await get("/api/v5/trade/fills-history?"+params);
    for(const row of data) {
      if(!row||row.instType!=="SWAP"||row.instId!==instId||
        typeof row.ordId!=="string"||!/^\d{1,24}$/.test(row.ordId)||
        typeof row.clOrdId!=="string"||
        (ordId!==undefined&&row.ordId!==ordId)||
        typeof row.billId!=="string"||!/^\d{1,24}$/.test(row.billId)||
        typeof row.tradeId!=="string"||!row.tradeId||
        typeof row.fillTime!=="string"||!/^\d{13}$/.test(row.fillTime)||
        typeof row.fillPnl!=="string"||!row.fillPnl.trim()||!Number.isFinite(Number(row.fillPnl))||
        typeof row.fee!=="string"||!row.fee.trim()||!Number.isFinite(Number(row.fee))||
        row.feeCcy!=="USDT"||!["net","long","short"].includes(row.posSide)||
        typeof row.subType!=="string"||!/^\d+$/.test(row.subType))fail("OKX_DEMO_FILL_HISTORY_INVALID");
    }
    return tagged(data);
  }
  async function getFundingBillsHistory({instId,after,limit=100}={}) {
    validateHistoryQuery({instId,after,limit});
    const params=new URLSearchParams({instType:"SWAP",instId,ccy:"USDT",mgnMode:"isolated",ctType:"linear",type:"8",limit:String(limit)});
    if(after!==undefined)params.set("after",after);
    const data=await get("/api/v5/account/bills-archive?"+params);
    for(const row of data) {
      if(!row||row.instType!=="SWAP"||row.instId!==instId||
        typeof row.billId!=="string"||!/^\d{1,24}$/.test(row.billId)||
        row.type!=="8"||typeof row.subType!=="string"||!/^\d+$/.test(row.subType))fail("OKX_DEMO_FUNDING_HISTORY_INVALID");
      if(!["173","174"].includes(row.subType))continue;
      if(row.ccy!=="USDT"||row.mgnMode!=="isolated"||
        typeof row.ts!=="string"||!/^\d{13}$/.test(row.ts)||
        typeof row.balChg!=="string"||!row.balChg.trim()||!Number.isFinite(Number(row.balChg))||
        typeof row.pnl!=="string"||!row.pnl.trim()||!Number.isFinite(Number(row.pnl)))fail("OKX_DEMO_FUNDING_HISTORY_INVALID");
      const delta=Number(row.balChg);
      if((row.subType==="173"&&delta>0)||(row.subType==="174"&&delta<0))fail("OKX_DEMO_FUNDING_SIGN_MISMATCH");
    }
    return tagged(data);
  }

  async function getPositionsHistory(instId) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const data = await get("/api/v5/account/positions-history?instType=SWAP&instId=" + instId + "&limit=100");
    if (data.some(row => !row || row.instId !== instId ||
        !["net","long","short"].includes(row.posSide) || row.mgnMode !== "isolated" ||
        typeof row.pos !== "string" || !/^-?(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(row.pos) ||
        !/^\d{13}$/.test(String(row.cTime)) || !/^\d{13}$/.test(String(row.uTime)))) {
      fail("OKX_DEMO_POSITION_HISTORY_INVALID");
    }
    return tagged(data);
  }
  async function getAccountConfig() {
    const data = await get(ENDPOINTS.accountConfig);
    if (data.length !== 1 || !data[0] || typeof data[0].acctLv !== "string" ||
        typeof data[0].posMode !== "string") fail("OKX_DEMO_ACCOUNT_CONFIG_INVALID");
    return tagged(data);
  }
  async function getLeverageInfo(instId) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const data = await get("/api/v5/account/leverage-info?instId=" + instId + "&mgnMode=isolated");
    if (!data.length || data.some(row => !row || row.instId !== instId ||
        row.mgnMode !== "isolated" || !["long","short","net"].includes(row.posSide) ||
        typeof row.lever !== "string" || !/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(row.lever))) {
      fail("OKX_DEMO_LEVERAGE_INFO_INVALID");
    }
    return tagged(data);
  }
  async function getOrderByClientId(instId, clOrdId) {
    if (!ALLOWED_INSTRUMENTS.has(instId) || typeof clOrdId !== "string" || !CLIENT_ID.test(clOrdId)) {
      fail("INVALID_ORDER_LOOKUP");
    }
    const data = await get("/api/v5/trade/order?instId=" + instId + "&clOrdId=" + clOrdId);
    if (data.length > 1 || data.some(row => !row || row.instId !== instId || row.clOrdId !== clOrdId ||
        typeof row.state !== "string" || typeof row.accFillSz !== "string" ||
        typeof row.sz !== "string" || typeof row.ordId !== "string")) {
      fail("OKX_DEMO_ORDER_LOOKUP_INVALID");
    }
    return tagged(data);
  }
  async function getAlgoOrderByClientId(algoClOrdId) {
    if (typeof algoClOrdId !== "string" || !CLIENT_ID.test(algoClOrdId)) fail("INVALID_ALGO_LOOKUP");
    const data = await get("/api/v5/trade/order-algo?algoClOrdId=" + algoClOrdId);
    if (data.length > 1 || data.some(row => !row || row.algoClOrdId !== algoClOrdId ||
        typeof row.state !== "string" || typeof row.instId !== "string")) {
      fail("OKX_DEMO_ALGO_LOOKUP_INVALID");
    }
    return tagged(data);
  }

  return Object.freeze({
    mode: "demo",
    readOnly: true,
    async getBalance() {
      const data = await get(ENDPOINTS.balance);
      if (data.length !== 1 || !data[0] || !Array.isArray(data[0].details)) {
        fail("OKX_DEMO_BALANCE_INVALID");
      }
      return tagged(data);
    },
    async getAccountPositionRisk() {
      const data = await get(ENDPOINTS.accountPositionRisk);
      if (data.length !== 1 || !data[0] || !Array.isArray(data[0].balData) ||
          !Array.isArray(data[0].posData) || typeof data[0].ts !== "string" ||
          !/^\d+$/.test(data[0].ts)) {
        fail("OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID");
      }
      return tagged(data);
    },
    getPositions,
    getPositionsHistory,
    getFillsHistory,
    getFundingBillsHistory,
    getAccountConfig,
    getLeverageInfo,
    getOrderByClientId,
    getAlgoOrderByClientId
  });
}
