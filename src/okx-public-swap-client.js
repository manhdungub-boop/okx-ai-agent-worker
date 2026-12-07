const API_BASE = "https://www.okx.com";
const MAX_RESPONSE_BYTES = 256 * 1024;
const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);

function fail(code) { throw new Error(code); }
function numeric(value, code = "OKX_RESPONSE_INVALID") {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) fail(code);
  return n;
}

async function requestJson(fetchImpl, path, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("OKX_PUBLIC_REQUEST_TIMEOUT"));
      }, timeoutMs);
    });
    const response = await Promise.race([
      fetchImpl(API_BASE + path, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "error",
        signal: controller.signal
      }),
      timeout
    ]);
    if (!response || response.status !== 200 || response.ok !== true) fail("OKX_PUBLIC_HTTP_ERROR");
    const declared = response.headers?.get?.("content-length");
    if (declared !== null && declared !== undefined) {
      const length = Number(declared);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) fail("OKX_PUBLIC_RESPONSE_TOO_LARGE");
    }
    const type = response.headers?.get?.("content-type") ?? "";
    if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(type)) fail("OKX_PUBLIC_CONTENT_TYPE_INVALID");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_PUBLIC_RESPONSE_TOO_LARGE");
    let body;
    try { body = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { fail("OKX_PUBLIC_JSON_INVALID"); }
    if (!body || body.code !== "0" || !Array.isArray(body.data)) fail("OKX_PUBLIC_API_ERROR");
    return body.data;
  } finally {
    clearTimeout(timer);
  }
}

export function createOkxPublicSwapClient({ fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail("INVALID_OKX_PUBLIC_CLIENT_CONFIGURATION");
  }

  async function getInstrument(instId) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const rows = await requestJson(fetchImpl, "/api/v5/public/instruments?instType=SWAP&instId=" + encodeURIComponent(instId), timeoutMs);
    const instrument = rows.find(row => row.instId === instId);
    if (!instrument || instrument.instType !== "SWAP" || instrument.settleCcy !== "USDT" ||
        instrument.ctType !== "linear" || instrument.state !== "live") fail("OKX_INSTRUMENT_NOT_TRADABLE");
    return Object.freeze({
      instrumentId: instrument.instId,
      // Preserve the exchange's exact decimal strings for the order payload
      // validator; numeric aliases below are for risk arithmetic only.
      instType: instrument.instType,
      ctType: instrument.ctType,
      ctVal: instrument.ctVal,
      ctValCcy: instrument.ctValCcy,
      settleCcy: instrument.settleCcy,
      lotSz: instrument.lotSz,
      minSz: instrument.minSz,
      tickSz: instrument.tickSz,
      contractValue: numeric(instrument.ctVal),
      contractValueCurrency: instrument.ctValCcy,
      settlementCurrency: instrument.settleCcy,
      contractType: instrument.ctType,
      lotSize: numeric(instrument.lotSz),
      minSize: numeric(instrument.minSz),
      tickSize: numeric(instrument.tickSz),
      state: instrument.state
    });
  }

  async function getMarketSnapshot(instId) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const query = encodeURIComponent(instId);
    const [instrument, tickerRows, markRows, fundingRows] = await Promise.all([
      getInstrument(instId),
      requestJson(fetchImpl, "/api/v5/market/ticker?instId=" + query, timeoutMs),
      requestJson(fetchImpl, "/api/v5/public/mark-price?instType=SWAP&instId=" + query, timeoutMs),
      requestJson(fetchImpl, "/api/v5/public/funding-rate?instId=" + query, timeoutMs)
    ]);
    const ticker = tickerRows.find(row => row.instId === instId);
    const mark = markRows.find(row => row.instId === instId);
    const funding = fundingRows.find(row => row.instId === instId);
    if (!ticker || !mark || !funding) fail("OKX_MARKET_DATA_MISSING");
    const tickerTs = numeric(ticker.ts, "OKX_MARKET_TIMESTAMP_INVALID");
    const markTs = numeric(mark.ts, "OKX_MARKET_TIMESTAMP_INVALID");
    const fundingRate = Number(funding.fundingRate);
    if (!Number.isFinite(fundingRate) || typeof funding.nextFundingTime !== "string" || !/^\d+$/.test(funding.nextFundingTime)) {
      fail("OKX_FUNDING_DATA_INVALID");
    }
    return Object.freeze({
      ...instrument,
      lastPrice: numeric(ticker.last),
      bidPrice: numeric(ticker.bidPx),
      askPrice: numeric(ticker.askPx),
      markPrice: numeric(mark.markPx),
      fundingRate,
      nextFundingTime: Number(funding.nextFundingTime),
      marketDataTimestamp: Math.min(tickerTs, markTs),
      source: "OKX_PUBLIC_REST",
      authenticated: false
    });
  }

  return Object.freeze({ getInstrument, getMarketSnapshot });
}
