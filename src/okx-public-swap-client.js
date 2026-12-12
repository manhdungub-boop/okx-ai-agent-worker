const API_BASES = Object.freeze(["https://openapi.okx.com", "https://www.okx.com"]);
const MAX_RESPONSE_BYTES = 256 * 1024;
const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);

function fail(code) { throw new Error(code); }
function numeric(value, code = "OKX_RESPONSE_INVALID") {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) fail(code);
  return n;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_REST_HOSTS = new Set(["openapi.okx.com", "www.okx.com"]);

async function fetchPublicResponse(fetchImpl, initialUrl, path, controller) {
  let response;
  let currentUrl = initialUrl;
  let lastNetworkError;
  for (const base of API_BASES) {
    currentUrl = base + path;
    try {
      response = await fetchImpl(currentUrl, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: controller.signal
      });
      break;
    } catch (error) {
      if (error?.name !== "TypeError") throw error;
      lastNetworkError = error;
    }
  }
  if (!response) return { response: null, lastNetworkError };
  if (REDIRECT_STATUSES.has(response.status)) {
    const location = response.headers?.get?.("location");
    let target;
    try { target = new URL(location, currentUrl); }
    catch { fail("OKX_PUBLIC_REDIRECT_REJECTED"); }
    const original = new URL(currentUrl);
    if (target.protocol !== "https:" || !ALLOWED_REST_HOSTS.has(target.hostname) ||
        target.username || target.password || target.port ||
        target.pathname !== original.pathname || target.search !== original.search ||
        target.hash) {
      fail("OKX_PUBLIC_REDIRECT_REJECTED");
    }
    try {
      response = await fetchImpl(target.href, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: controller.signal
      });
    } catch (error) {
      if (error?.name === "TypeError") {
        return { response: null, lastNetworkError: error };
      }
      throw error;
    }
    if (REDIRECT_STATUSES.has(response.status)) fail("OKX_PUBLIC_REDIRECT_LIMIT");
  }
  return { response, lastNetworkError };
}

async function requestJson(fetchImpl, path, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const operation = (async () => {
    // Some edge locations cannot establish a connection to the dedicated
    // REST hostname. Retry only the same fixed public GET against OKX's
    // documented legacy global hostname. Redirects are handled separately
    // and validated before any second request is issued.
    const { response, lastNetworkError } = await fetchPublicResponse(
      fetchImpl, API_BASES[0] + path, path, controller
    );
    if (!response && lastNetworkError) {
      const endpoint = (path.startsWith("/api/v5/market/candles?") || path.startsWith("/api/v5/market/history-candles?"))
        ? "CANDLES"
        : path.startsWith("/api/v5/market/books?")
          ? "BOOKS"
          : path.startsWith("/api/v5/market/ticker?")
            ? "TICKER"
          : path.startsWith("/api/v5/public/instruments?")
            ? "INSTRUMENTS"
            : path.startsWith("/api/v5/public/mark-price?")
              ? "MARK_PRICE"
               : path.startsWith("/api/v5/public/funding-rate-history?")
                ? "FUNDING_RATE_HISTORY"
                : path.startsWith("/api/v5/public/funding-rate?")
                  ? "FUNDING_RATE"
                  : path.startsWith("/api/v5/market/history-mark-price-candles?")
                    ? "MARK_PRICE_CANDLES"
                    : "UNKNOWN";
      fail("OKX_PUBLIC_NETWORK_" + endpoint + "_ERROR");
    }
    if (!response || response.status !== 200 || response.ok !== true) fail("OKX_PUBLIC_HTTP_ERROR");
    const declared = response.headers?.get?.("content-length");
    if (declared !== null && declared !== undefined) {
      const length = Number(declared);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESPONSE_BYTES) fail("OKX_PUBLIC_RESPONSE_TOO_LARGE");
    }
    const type = response.headers?.get?.("content-type") ?? "";
    if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(type)) fail("OKX_PUBLIC_CONTENT_TYPE_INVALID");
    const reader = response.body?.getReader?.();
    if (!reader) fail("OKX_PUBLIC_BODY_STREAM_REQUIRED");
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (error) {
          if (error?.name === "TypeError") {
            const endpoint = (path.startsWith("/api/v5/market/candles?") || path.startsWith("/api/v5/market/history-candles?"))
              ? "CANDLES"
              : path.startsWith("/api/v5/market/books?")
                ? "BOOKS"
                : path.startsWith("/api/v5/market/ticker?")
                  ? "TICKER"
                : path.startsWith("/api/v5/public/instruments?")
                  ? "INSTRUMENTS"
                  : path.startsWith("/api/v5/public/mark-price?")
                    ? "MARK_PRICE"
                     : path.startsWith("/api/v5/public/funding-rate-history?")
                      ? "FUNDING_RATE_HISTORY"
                      : path.startsWith("/api/v5/public/funding-rate?")
                        ? "FUNDING_RATE"
                        : path.startsWith("/api/v5/market/history-mark-price-candles?")
                          ? "MARK_PRICE_CANDLES"
                          : "UNKNOWN";
            fail("OKX_PUBLIC_NETWORK_" + endpoint + "_ERROR");
          }
          throw error;
        }
        const { done, value } = chunk;
        if (done) break;
        if (!(value instanceof Uint8Array)) fail("OKX_PUBLIC_BODY_INVALID");
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          try { await reader.cancel(); } catch {}
          fail("OKX_PUBLIC_RESPONSE_TOO_LARGE");
        }
        chunks.push(value);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    let body;
    try { body = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { fail("OKX_PUBLIC_JSON_INVALID"); }
    if (!body || body.code !== "0" || !Array.isArray(body.data)) fail("OKX_PUBLIC_API_ERROR");
    return body.data;
  })();
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("OKX_PUBLIC_REQUEST_TIMEOUT"));
      }, timeoutMs);
    });
    return await Promise.race([operation, timeout]);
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
      baseCcy: instrument.baseCcy,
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

  async function getCandles(instId, bar = "5m", limit = 100, after) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const bars = new Set(["1m","3m","5m","15m","30m","1H","2H","4H","1D"]);
    if (!bars.has(bar) || !Number.isSafeInteger(limit) || limit < 30 || limit > 300 ||
        (after !== undefined && (typeof after !== "string" || !/^\d{13}$/.test(after)))) {
      fail("INVALID_CANDLE_QUERY");
    }
    const params = new URLSearchParams({instId,bar,limit:String(limit)});
    if (after !== undefined) params.set("after",after);
    const rows = await requestJson(fetchImpl,
      "/api/v5/market/candles?" + params.toString(), timeoutMs);
    if (rows.length < 30 || rows.length > limit) fail("OKX_CANDLE_COUNT_INVALID");
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 9 || typeof row[0] !== "string" ||
          !/^\d{13}$/.test(row[0]) || !["0","1"].includes(String(row[8]))) {
        fail("OKX_CANDLE_ROW_INVALID");
      }
      const [open,high,low,close,volume]=row.slice(1,6).map(Number);
      if (![open,high,low,close,volume].every(Number.isFinite) ||
          open<=0 || high<=0 || low<=0 || close<=0 || volume<0 ||
          high<Math.max(open,close,low) || low>Math.min(open,close,high)) {
        fail("OKX_CANDLE_VALUES_INVALID");
      }
      if (after !== undefined && Number(row[0]) >= Number(after)) {
        fail("OKX_CANDLE_CURSOR_NOT_OLDER");
      }
    }
    return Object.freeze({
      code:"0",data:Object.freeze(rows.map(row=>Object.freeze([...row]))),
      source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:instId,bar
    });
  }

  async function getHistoryCandles(instId, bar = "5m", limit = 300, after) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    if (bar !== "5m" || !Number.isSafeInteger(limit) || limit < 30 || limit > 100 ||
        (after !== undefined && (typeof after !== "string" || !/^\d{13}$/.test(after)))) {
      fail("INVALID_HISTORY_CANDLE_QUERY");
    }
    const params = new URLSearchParams({instId,bar,limit:String(limit)});
    if (after !== undefined) params.set("after",after);
    const rows = await requestJson(fetchImpl,"/api/v5/market/history-candles?"+params.toString(),timeoutMs);
    if (rows.length > limit) fail("OKX_HISTORY_CANDLE_COUNT_INVALID");
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 9 || typeof row[0] !== "string" ||
          !/^\d{13}$/.test(row[0]) || !["0","1"].includes(String(row[8]))) {
        fail("OKX_HISTORY_CANDLE_ROW_INVALID");
      }
      const [open,high,low,close,volume]=row.slice(1,6).map(Number);
      if (![open,high,low,close,volume].every(Number.isFinite) ||
          open<=0 || high<=0 || low<=0 || close<=0 || volume<0 ||
          high<Math.max(open,close,low) || low>Math.min(open,close,high)) {
        fail("OKX_HISTORY_CANDLE_VALUES_INVALID");
      }
    }
    return Object.freeze({
      code:"0",source:"OKX_PUBLIC_REST",authenticated:false,
      instrumentId:instId,bar,
      data:Object.freeze(rows.map(row=>Object.freeze([...row])))
    });
  }

  async function getFundingRateHistory(instId, limit = 400, after) {
    if (!ALLOWED_INSTRUMENTS.has(instId) || !Number.isSafeInteger(limit) || limit < 1 || limit > 400 ||
        (after !== undefined && (typeof after !== "string" || !/^\d{13}$/.test(after)))) {
      fail("INVALID_FUNDING_HISTORY_QUERY");
    }
    const params = new URLSearchParams({instId,limit:String(limit)});
    if (after !== undefined) params.set("after",after);
    const rows = await requestJson(fetchImpl,"/api/v5/public/funding-rate-history?"+params.toString(),timeoutMs);
    if (!Array.isArray(rows) || rows.length > limit) fail("OKX_FUNDING_HISTORY_COUNT_INVALID");
    const seen = new Set();
    for (const row of rows) {
      if (!row || row.instId !== instId || typeof row.fundingTime !== "string" ||
          !/^\d{13}$/.test(row.fundingTime) ||
          typeof row.realizedRate !== "string" ||
          !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row.realizedRate) ||
          !Number.isFinite(Number(row.realizedRate)) ||
          (after !== undefined && Number(row.fundingTime) >= Number(after)) ||
          seen.has(row.fundingTime)) fail("OKX_FUNDING_HISTORY_ROW_INVALID");
      seen.add(row.fundingTime);
    }
    return Object.freeze({code:"0",source:"OKX_PUBLIC_REST",authenticated:false,
      instrumentId:instId,data:Object.freeze(rows.map(row=>Object.freeze({...row})))});
  }

  async function getHistoryMarkPriceCandles(instId, bar = "1H", limit = 100, after) {
    if (!ALLOWED_INSTRUMENTS.has(instId) || bar !== "1H" ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        (after !== undefined && (typeof after !== "string" || !/^\d{13}$/.test(after)))) {
      fail("INVALID_MARK_PRICE_HISTORY_QUERY");
    }
    const params = new URLSearchParams({instId,bar,limit:String(limit)});
    if (after !== undefined) params.set("after",after);
    const rows = await requestJson(fetchImpl,"/api/v5/market/history-mark-price-candles?"+params.toString(),timeoutMs);
    if (!Array.isArray(rows) || rows.length > limit) fail("OKX_MARK_PRICE_HISTORY_COUNT_INVALID");
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 6 || typeof row[0] !== "string" ||
          !/^\d{13}$/.test(row[0]) || !["0","1"].includes(String(row[5])) ||
          !row.slice(1,5).map(Number).every(value=>Number.isFinite(value)&&value>0) ||
          Number(row[2])<Math.max(Number(row[1]),Number(row[4]),Number(row[3])) ||
          Number(row[3])>Math.min(Number(row[1]),Number(row[4]),Number(row[2])) ||
          (after !== undefined && Number(row[0]) >= Number(after))) {
        fail("OKX_MARK_PRICE_HISTORY_ROW_INVALID");
      }
    }
    return Object.freeze({code:"0",source:"OKX_PUBLIC_REST",authenticated:false,
      instrumentId:instId,bar,data:Object.freeze(rows.map(row=>Object.freeze([...row])))});
  }

  async function getOrderBook(instId, depth = 20) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    if (!Number.isSafeInteger(depth) || depth < 1 || depth > 50) fail("INVALID_ORDER_BOOK_DEPTH");
    const params = new URLSearchParams({ instId, sz: String(depth) });
    const rows = await requestJson(fetchImpl, "/api/v5/market/books?" + params.toString(), timeoutMs);
    if (!Array.isArray(rows) || rows.length !== 1) fail("OKX_ORDER_BOOK_MISSING");
    const book = rows[0];
    const validLevel = row => Array.isArray(row) && row.length >= 4 &&
      typeof row[0] === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row[0]) &&
      Number.isFinite(Number(row[0])) && Number(row[0]) > 0 &&
      typeof row[1] === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row[1]) &&
      Number.isFinite(Number(row[1])) && Number(row[1]) > 0 &&
      typeof row[3] === "string" && /^\d+$/.test(row[3]) && Number.isSafeInteger(Number(row[3])) && Number(row[3]) >= 1;
    if (!book || (book.instId !== undefined && book.instId !== instId) ||
        typeof book.ts !== "string" || !/^\d{13}$/.test(book.ts) ||
        !Array.isArray(book.bids) || !Array.isArray(book.asks) ||
        book.bids.length < 1 || book.asks.length < 1 ||
        book.bids.length > depth || book.asks.length > depth ||
        !book.bids.every(validLevel) || !book.asks.every(validLevel)) {
      fail("OKX_ORDER_BOOK_INVALID");
    }
    const bids = book.bids.map(row => ({ price: row[0], size: row[1], orders: Number(row[3]) }));
    const asks = book.asks.map(row => ({ price: row[0], size: row[1], orders: Number(row[3]) }));
    for (let i = 1; i < bids.length; i += 1) {
      if (Number(bids[i - 1].price) < Number(bids[i].price)) fail("OKX_ORDER_BOOK_BID_ORDER_INVALID");
    }
    for (let i = 1; i < asks.length; i += 1) {
      if (Number(asks[i - 1].price) > Number(asks[i].price)) fail("OKX_ORDER_BOOK_ASK_ORDER_INVALID");
    }
    if (Number(bids[0].price) >= Number(asks[0].price)) fail("OKX_ORDER_BOOK_CROSSED");
    return Object.freeze({
      instrumentId: instId,
      source: "OKX_PUBLIC_REST",
      authenticated: false,
      timestamp: Number(book.ts),
      sequenceId: Number.isSafeInteger(book.seqId) ? book.seqId : null,
      bids: Object.freeze(bids.map(row => Object.freeze(row))),
      asks: Object.freeze(asks.map(row => Object.freeze(row)))
    });
  }

  async function getPositionTiers(instId) {
    if (!ALLOWED_INSTRUMENTS.has(instId)) fail("INSTRUMENT_NOT_ALLOWED");
    const underlying = instId.replace(/-SWAP$/, "");
    const rows = await requestJson(fetchImpl,
      "/api/v5/public/position-tiers?instType=SWAP&tdMode=isolated&uly=" + encodeURIComponent(underlying),
      timeoutMs);
    if (!rows.length || rows.some(row => !row || row.uly !== underlying ||
        !/^\d+$/.test(String(row.tier)) ||
        typeof row.minSz !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row.minSz) ||
        typeof row.maxSz !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row.maxSz) ||
        typeof row.mmr !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row.mmr) ||
        typeof row.imr !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row.imr) ||
        typeof row.maxLever !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row.maxLever))) {
      fail("OKX_POSITION_TIERS_INVALID");
    }
    return Object.freeze({
      mode:"demo",readOnly:true,source:"OKX_PUBLIC_REST",authenticated:false,
      instrumentId:instId,tdMode:"isolated",
      data:Object.freeze(rows.map(row=>Object.freeze({...row})))
    });
  }

  return Object.freeze({ getInstrument, getMarketSnapshot, getOrderBook, getCandles, getHistoryCandles, getFundingRateHistory, getHistoryMarkPriceCandles, getPositionTiers });
}
