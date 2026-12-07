const VENUES = new Set(["binance", "okx", "bitget", "bybit", "gateio", "kucoin", "mexc"]);
const SYMBOL = /^[A-Z0-9]{2,20}-[A-Z0-9]{2,20}$/;
const BASE_URLS = {
  binance: "https://api.binance.com",
  okx: "https://www.okx.com",
  bitget: "https://api.bitget.com",
  bybit: "https://api.bybit.com",
  gateio: "https://api.gateio.ws",
  kucoin: "https://api.kucoin.com",
  mexc: "https://api.mexc.com"
};

function symbolFor(exchange, instrument) {
  const [base, quote] = instrument.split("-");
  if (exchange === "okx" || exchange === "kucoin") return instrument;
  if (exchange === "gateio") return `${base}_${quote}`;
  return `${base}${quote}`;
}

function positive(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

function parsePayload(exchange, payload, observedAt) {
  let bid, ask, timestamp = observedAt, timestampSource = "local_observation";
  if (exchange === "binance" || exchange === "mexc") {
    const row = payload;
    bid = positive(row?.bidPrice);
    ask = positive(row?.askPrice);
  } else if (exchange === "okx") {
    const row = payload?.data?.[0];
    bid = positive(row?.bidPx);
    ask = positive(row?.askPx);
    const ts = Number(row?.ts);
    if (Number.isFinite(ts) && ts > 0) { timestamp = ts; timestampSource = "exchange"; }
    if (payload?.code !== "0") bid = ask = NaN;
  } else if (exchange === "bitget") {
    const row = payload?.data;
    bid = positive(row?.bids?.[0]?.[0]);
    ask = positive(row?.asks?.[0]?.[0]);
    const ts = Number(row?.ts);
    if (Number.isFinite(ts) && ts > 0) { timestamp = ts; timestampSource = "exchange"; }
    if (payload?.code !== "00000") bid = ask = NaN;
  } else if (exchange === "bybit") {
    const row = payload?.result?.list?.[0];
    bid = positive(row?.bid1Price);
    ask = positive(row?.ask1Price);
    const ts = Number(payload?.time);
    if (payload?.retCode === 0 && Number.isFinite(ts) && ts > 0) { timestamp = ts; timestampSource = "exchange"; }
    else bid = ask = NaN;
  } else if (exchange === "gateio") {
    const row = payload;
    bid = positive(row?.bids?.[0]?.[0]);
    ask = positive(row?.asks?.[0]?.[0]);
  } else if (exchange === "kucoin") {
    const row = payload?.data;
    bid = positive(row?.bestBid);
    ask = positive(row?.bestAsk);
    const ts = Number(row?.time);
    if (payload?.code === "200000" && Number.isFinite(ts) && ts > 0) { timestamp = ts; timestampSource = "exchange"; }
    else bid = ask = NaN;
  }
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid > ask) {
    throw new Error("INVALID_OR_UNSUPPORTED_EXCHANGE_QUOTE");
  }
  return { bid, ask, timestamp, timestampSource };
}

function requestUrl(exchange, instrument) {
  const symbol = symbolFor(exchange, instrument);
  const urls = {
    binance: `/api/v3/ticker/bookTicker?symbol=${encodeURIComponent(symbol)}`,
    okx: `/api/v5/market/ticker?instId=${encodeURIComponent(symbol)}`,
    bitget: `/api/v2/spot/market/orderbook?symbol=${encodeURIComponent(symbol)}&type=step0&limit=1`,
    bybit: `/v5/market/tickers?category=spot&symbol=${encodeURIComponent(symbol)}`,
    gateio: `/api/v4/spot/order_book?currency_pair=${encodeURIComponent(symbol)}&limit=1`,
    kucoin: `/api/v1/market/orderbook/level1?symbol=${encodeURIComponent(symbol)}`,
    mexc: `/api/v3/ticker/bookTicker?symbol=${encodeURIComponent(symbol)}`
  };
  return BASE_URLS[exchange] + urls[exchange];
}

export async function fetchPublicSpotQuote(exchange, instrument, feeRate, fetchImpl = fetch, now = () => Date.now()) {
  if (!VENUES.has(exchange)) throw new Error("UNSUPPORTED_EXCHANGE");
  if (typeof instrument !== "string" || !SYMBOL.test(instrument)) throw new Error("INVALID_SPOT_INSTRUMENT");
  if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate > 0.02) throw new Error("INVALID_FEE_RATE");
  const observedAt = now();
  const response = await fetchImpl(requestUrl(exchange, instrument), {
    method: "GET",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error("EXCHANGE_HTTP_ERROR");
  const payload = await response.json();
  const parsed = parsePayload(exchange, payload, observedAt);
  return {
    exchange,
    instrument,
    bid: parsed.bid,
    ask: parsed.ask,
    timestamp: parsed.timestamp,
    timestampSource: parsed.timestampSource,
    observedAt,
    feeRate
  };
}

export async function scanPublicSpotQuotes({ instrument, exchanges, feeRates, transferCostPerUnit }, fetchImpl = fetch, now = () => Date.now()) {
  if (typeof instrument !== "string" || !SYMBOL.test(instrument)) throw new Error("INVALID_SPOT_INSTRUMENT");
  if (!Array.isArray(exchanges) || exchanges.length < 2 || exchanges.length > 7) throw new Error("EXCHANGES_MUST_CONTAIN_2_TO_7_ITEMS");
  if (new Set(exchanges).size !== exchanges.length || exchanges.some(x => !VENUES.has(x))) throw new Error("INVALID_OR_DUPLICATE_EXCHANGE");
  if (!feeRates || typeof feeRates !== "object" || Array.isArray(feeRates)) throw new Error("FEE_RATES_REQUIRED");
  if (!Number.isFinite(transferCostPerUnit) || transferCostPerUnit < 0 || transferCostPerUnit > 1_000_000) throw new Error("VALID_TRANSFER_COST_REQUIRED");
  if (exchanges.some(exchange => !Number.isFinite(feeRates[exchange]) || feeRates[exchange] < 0 || feeRates[exchange] > 0.02)) throw new Error("VALID_FEE_RATE_REQUIRED_FOR_EACH_EXCHANGE");
  const results = await Promise.all(exchanges.map(async exchange => {
    try {
      const feeRate = feeRates[exchange];
      const quote = await fetchPublicSpotQuote(exchange, instrument, feeRate, fetchImpl, now);
      return { exchange, ok: true, quote };
    } catch (error) {
      return { exchange, ok: false, error: error.message || "MARKET_DATA_UNAVAILABLE" };
    }
  }));
  return {
    instrument,
    readOnly: true,
    exchangesRequested: exchanges.length,
    successfulQuotes: results.filter(x => x.ok).length,
    failedQuotes: results.filter(x => !x.ok).length,
    results
  };
}
