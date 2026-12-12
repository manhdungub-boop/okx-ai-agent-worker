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

function fail(code) { throw new Error(code); }

async function readJsonResponse(response) {
  if (!response || response.status !== 200 || response.ok !== true) {
    fail("OKX_DEMO_HTTP_ERROR");
  }
  const contentType = response.headers?.get?.("content-type") ?? "";
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) {
    fail("OKX_DEMO_CONTENT_TYPE_INVALID");
  }
  const contentLength = response.headers?.get?.("content-length");
  if (contentLength !== null && contentLength !== undefined) {
    const length = Number(contentLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) {
      fail("OKX_DEMO_RESPONSE_TOO_LARGE");
    }
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_DEMO_RESPONSE_TOO_LARGE");
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    fail("OKX_DEMO_JSON_INVALID");
  }
  if (!body || body.code !== "0" || !Array.isArray(body.data)) {
    fail("OKX_DEMO_API_ERROR");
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
    const headers = await signer.signGet(path);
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
        const response = await fetchImpl(API_BASE + path, {
          method: "GET",
          headers,
          redirect: "error",
          signal: controller.signal
        });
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
  async function getPendingOrders(instId) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const params = new URLSearchParams({ instType: "SWAP", instId, limit: "100" });
    const data = await get("/api/v5/trade/orders-pending?" + params);
    if (data.length >= 100 || data.some(row => !row || row.instType !== "SWAP" ||
        row.instId !== instId || typeof row.ordId !== "string" || !/^\d{1,24}$/.test(row.ordId) ||
        typeof row.clOrdId !== "string" ||
        !["live", "partially_filled"].includes(row.state) ||
        !["buy", "sell"].includes(row.side) || !["long", "short", "net"].includes(row.posSide) ||
        row.tdMode !== "isolated" || typeof row.reduceOnly !== "string" ||
        !["true", "false"].includes(row.reduceOnly) ||
        !/^\d{13}$/.test(String(row.cTime)) || !/^\d{13}$/.test(String(row.uTime)))) {
      fail("OKX_DEMO_PENDING_ORDERS_INVALID_OR_INCOMPLETE");
    }
    return tagged(data);
  }
  async function getPendingAlgoOrders({ instId, ordType } = {}) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const allowedTypes = new Set(["conditional", "oco", "chase", "trigger", "move_order_stop", "iceberg", "twap", "smart_iceberg"]);
    if (typeof ordType !== "string" || !allowedTypes.has(ordType)) fail("INVALID_PENDING_ALGO_TYPE");
    const params = new URLSearchParams({ instType: "SWAP", instId, ordType, limit: "100" });
    const data = await get("/api/v5/trade/orders-algo-pending?" + params);
    if (data.length >= 100 || data.some(row => !row || row.instType !== "SWAP" ||
        row.instId !== instId || row.ordType !== ordType ||
        typeof row.algoId !== "string" || !/^\d{1,24}$/.test(row.algoId) ||
        typeof row.state !== "string" || !["live", "pause"].includes(row.state) ||
        !["buy", "sell"].includes(row.side) || !["long", "short", "net"].includes(row.posSide) ||
        row.tdMode !== "isolated" || typeof row.reduceOnly !== "string" ||
        !["true", "false"].includes(row.reduceOnly) ||
        !/^\d{13}$/.test(String(row.cTime)) || !/^\d{13}$/.test(String(row.uTime)))) {
      fail("OKX_DEMO_PENDING_ALGO_ORDERS_INVALID_OR_INCOMPLETE");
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
  async function getOrderById(instId, ordId) {
    if (!ALLOWED_INSTRUMENTS.has(instId) || typeof ordId !== "string" || !/^\d{1,24}$/.test(ordId)) {
      fail("INVALID_ORDER_ID_LOOKUP");
    }
    const params = new URLSearchParams({ instId, ordId });
    const data = await get("/api/v5/trade/order?" + params);
    if (data.length > 1 || data.some(row => !row || row.instId !== instId || row.ordId !== ordId ||
        typeof row.clOrdId !== "string" || typeof row.state !== "string" ||
        typeof row.accFillSz !== "string" || typeof row.sz !== "string" ||
        typeof row.side !== "string" || typeof row.source !== "string")) {
      fail("OKX_DEMO_CHILD_ORDER_LOOKUP_INVALID");
    }
    return tagged(data);
  }
  async function getAlgoOrdersHistory({ instId, ordType = "conditional", state, after, before, limit = 100 } = {}) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    if (!["conditional", "oco"].includes(ordType)) fail("INVALID_ALGO_HISTORY_TYPE");
    if (!["effective", "partially_effective", "canceled", "order_failed", "partially_failed"].includes(state)) fail("INVALID_ALGO_HISTORY_STATE");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("INVALID_HISTORY_LIMIT");
    for (const [key, value] of [["after", after], ["before", before]]) {
      if (value !== undefined && (typeof value !== "string" || !/^\d{1,24}$/.test(value))) fail("INVALID_ALGO_HISTORY_CURSOR");
    }
    if (after !== undefined && before !== undefined && BigInt(after) >= BigInt(before)) fail("INVALID_ALGO_HISTORY_RANGE");
    const params = new URLSearchParams({ instType: "SWAP", instId, ordType, state, limit: String(limit) });
    if (after !== undefined) params.set("after", after);
    if (before !== undefined) params.set("before", before);
    const data = await get("/api/v5/trade/orders-algo-history?" + params);
    if (data.some(row => !row || row.instId !== instId || row.ordType !== ordType ||
        typeof row.algoId !== "string" || !/^\d{1,24}$/.test(row.algoId) ||
        typeof row.algoClOrdId !== "string" || !CLIENT_ID.test(row.algoClOrdId) ||
        typeof row.state !== "string" || !["effective", "partially_effective", "canceled", "order_failed", "partially_failed"].includes(row.state) ||
        !/^\d{13}$/.test(String(row.cTime)) || !/^\d{13}$/.test(String(row.uTime)) ||
        (row.ordIdList !== undefined && (!Array.isArray(row.ordIdList) || row.ordIdList.some(id => typeof id !== "string" || !/^\d{1,24}$/.test(id)))))) {
      fail("OKX_DEMO_ALGO_HISTORY_INVALID");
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
    getOrderById,
    getAlgoOrderByClientId,
    getAlgoOrdersHistory,
    getPendingOrders,
    getPendingAlgoOrders
  });
}
