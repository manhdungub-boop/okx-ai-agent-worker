const ALLOWED_EXCHANGES = new Set([
  "binance", "okx", "bitget", "bybit", "gateio", "kucoin", "mexc"
]);
const INSTRUMENT_PATTERN = /^[A-Z0-9]{2,20}-[A-Z0-9]{2,20}$/;
const finitePositive = (value) => Number.isFinite(value) && value > 0;
const round = (value) => Number(value.toFixed(8));

function timestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.length <= 40) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

export function analyzeCrossExchangeQuotes(input) {
  const {
    instrument,
    quotes,
    nowMs = Date.now(),
    maxAgeMs = 30_000,
    slippageRate = 0.0005,
    transferCostPerUnit = 0
  } = input ?? {};

  if (typeof instrument !== "string" || !INSTRUMENT_PATTERN.test(instrument)) {
    throw new Error("INVALID_SPOT_INSTRUMENT");
  }
  if (!Array.isArray(quotes) || quotes.length < 2 || quotes.length > 50) {
    throw new Error("QUOTES_MUST_CONTAIN_2_TO_50_ITEMS");
  }
  if (!Number.isFinite(nowMs) || nowMs <= 0) throw new Error("INVALID_NOW_TIMESTAMP");
  if (!Number.isFinite(maxAgeMs) || maxAgeMs < 1000 || maxAgeMs > 300_000) {
    throw new Error("INVALID_MAX_AGE");
  }
  if (!Number.isFinite(slippageRate) || slippageRate < 0 || slippageRate > 0.05) {
    throw new Error("INVALID_SLIPPAGE_RATE");
  }
  if (!Number.isFinite(transferCostPerUnit) || transferCostPerUnit < 0 || transferCostPerUnit > 1_000_000) {
    throw new Error("INVALID_TRANSFER_COST");
  }

  const valid = [];
  const seenExchanges = new Set();
  const rejected = { invalid: 0, stale: 0, future: 0, duplicate: 0 };

  for (const quote of quotes) {
    const exchange = String(quote?.exchange ?? "").toLowerCase();
    const bid = Number(quote?.bid);
    const ask = Number(quote?.ask);
    const ts = timestampMs(quote?.timestamp);
    const feeRate = Number(quote?.feeRate);

    if (!ALLOWED_EXCHANGES.has(exchange) || quote?.instrument !== instrument ||
        !finitePositive(bid) || !finitePositive(ask) || bid > ask ||
        !Number.isFinite(feeRate) || feeRate < 0 || feeRate > 0.02 ||
        !Number.isFinite(ts)) {
      rejected.invalid += 1;
      continue;
    }
    if (seenExchanges.has(exchange)) {
      rejected.duplicate += 1;
      continue;
    }
    seenExchanges.add(exchange);
    if (ts > nowMs + 5000) {
      rejected.future += 1;
      continue;
    }
    if (nowMs - ts > maxAgeMs) {
      rejected.stale += 1;
      continue;
    }
    valid.push({ exchange, bid, ask, timestamp: ts, feeRate });
  }

  const opportunities = [];
  for (const buy of valid) {
    for (const sell of valid) {
      if (buy.exchange === sell.exchange) continue;
      const buyCostPerUnit = buy.ask * (1 + slippageRate) * (1 + buy.feeRate);
      const sellProceedsPerUnit = sell.bid * (1 - slippageRate) * (1 - sell.feeRate);
      const grossEdgePerUnit = sell.bid - buy.ask;
      const netEdgePerUnit = sellProceedsPerUnit - buyCostPerUnit - transferCostPerUnit;
      const netEdgePct = netEdgePerUnit / buyCostPerUnit * 100;
      if (![buyCostPerUnit, sellProceedsPerUnit, grossEdgePerUnit, netEdgePerUnit, netEdgePct].every(Number.isFinite)) {
        continue;
      }
      opportunities.push({
        buyExchange: buy.exchange,
        sellExchange: sell.exchange,
        instrument,
        buyAsk: round(buy.ask),
        sellBid: round(sell.bid),
        grossEdgePerUnit: round(grossEdgePerUnit),
        estimatedBuyCostPerUnit: round(buyCostPerUnit),
        estimatedSellProceedsPerUnit: round(sellProceedsPerUnit),
        transferCostPerUnit: round(transferCostPerUnit),
        netEdgePerUnit: round(netEdgePerUnit),
        netEdgePct: round(netEdgePct),
        profitableAfterCosts: netEdgePerUnit > 0,
        oldestQuoteAgeMs: Math.max(nowMs - buy.timestamp, nowMs - sell.timestamp)
      });
    }
  }

  opportunities.sort((a, b) => b.netEdgePerUnit - a.netEdgePerUnit);
  return {
    mode: "paper",
    readOnly: true,
    ordersSubmitted: false,
    orderWritesEnabled: false,
    liveTradingEnabled: false,
    instrument,
    evaluatedQuotes: valid.length,
    rejectedQuotes: rejected,
    opportunities: opportunities.slice(0, 20),
    bestOpportunity: opportunities[0] ?? null,
    disclaimer: "Indicative cross-exchange spread analysis only. It excludes withdrawal/network fees, transfer delays, inventory constraints, funding, market impact and execution failure. No orders or transfers are made."
  };
}
