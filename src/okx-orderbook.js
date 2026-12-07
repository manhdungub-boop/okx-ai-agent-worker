const SYMBOL = /^[A-Z0-9]{2,20}-[A-Z0-9]{2,20}$/;

function parseLevel(level) {
  const price = Number(level?.[0]);
  const quantity = Number(level?.[1]);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
    throw new Error("INVALID_ORDERBOOK_LEVEL");
  }
  return { price, quantity };
}

export function analyzeOkxOrderBook(payload, instrument, nowMs = Date.now(), maxAgeMs = 5000) {
  if (typeof instrument !== "string" || !SYMBOL.test(instrument)) throw new Error("INVALID_SPOT_INSTRUMENT");
  if (!Number.isFinite(nowMs) || nowMs <= 0) throw new Error("INVALID_NOW_TIMESTAMP");
  if (!Number.isFinite(maxAgeMs) || maxAgeMs < 500 || maxAgeMs > 30000) throw new Error("INVALID_MAX_AGE");
  if (payload?.code !== "0" || !Array.isArray(payload?.data) || !payload.data[0]) {
    throw new Error("OKX_ORDERBOOK_RESPONSE_ERROR");
  }

  const book = payload.data[0];
  const timestamp = Number(book.ts);
  if (!Number.isFinite(timestamp) || timestamp <= 0) throw new Error("INVALID_ORDERBOOK_TIMESTAMP");
  const ageMs = nowMs - timestamp;
  if (ageMs < -2000) throw new Error("FUTURE_ORDERBOOK_TIMESTAMP");
  if (ageMs > maxAgeMs) throw new Error("STALE_ORDERBOOK");

  if (!Array.isArray(book.bids) || !Array.isArray(book.asks) ||
      book.bids.length < 1 || book.asks.length < 1 ||
      book.bids.length > 50 || book.asks.length > 50) {
    throw new Error("INVALID_ORDERBOOK_DEPTH");
  }
  const bids = book.bids.map(parseLevel);
  const asks = book.asks.map(parseLevel);
  for (let i = 1; i < bids.length; i++) {
    if (bids[i].price > bids[i - 1].price) throw new Error("UNSORTED_BIDS");
  }
  for (let i = 1; i < asks.length; i++) {
    if (asks[i].price < asks[i - 1].price) throw new Error("UNSORTED_ASKS");
  }

  const bestBid = bids[0].price;
  const bestAsk = asks[0].price;
  if (bestBid > bestAsk) throw new Error("CROSSED_ORDERBOOK");
  const midpoint = (bestBid + bestAsk) / 2;
  const spread = bestAsk - bestBid;
  const bidDepth = bids.reduce((sum, level) => sum + level.quantity, 0);
  const askDepth = asks.reduce((sum, level) => sum + level.quantity, 0);
  const totalDepth = bidDepth + askDepth;
  const imbalance = totalDepth > 0 ? (bidDepth - askDepth) / totalDepth : 0;
  const round = value => Number(value.toFixed(8));

  return {
    source: "OKX_PUBLIC_ORDERBOOK",
    readOnly: true,
    instrument,
    timestamp,
    ageMs: Math.max(0, ageMs),
    bestBid: round(bestBid),
    bestAsk: round(bestAsk),
    midpoint: round(midpoint),
    spread: round(spread),
    spreadBps: round((spread / midpoint) * 10000),
    bidDepthQty: round(bidDepth),
    askDepthQty: round(askDepth),
    depthImbalance: round(imbalance),
    levels: Math.min(bids.length, asks.length),
    stale: false
  };
}
