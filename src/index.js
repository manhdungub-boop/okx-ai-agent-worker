import { simulatePaperPortfolio } from "./paper-ledger.js";
import { analyzeOkxOrderBook } from "./okx-orderbook.js";
import { analyzeOkxSpotSignal } from "./okx-signal.js";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};

const MARKET_ORIGIN = "https://www.okx.com";
const INSTRUMENT_PATTERN = /^[A-Z0-9]{2,20}-[A-Z0-9]{2,20}$/;
const SIGNAL_BARS = new Set(["1m", "3m", "5m", "15m", "30m", "1H", "2H", "4H", "1D"]);
const PAPER_FEE_RATE = 0.001;
const PAPER_SLIPPAGE_RATE = 0.0005;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS
  });
}

function methodNotAllowed() {
  return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
}

async function loadSpotTicker(instrument, fetchImpl) {
  let upstream;
  try {
    upstream = await fetchImpl(
      `${MARKET_ORIGIN}/api/v5/market/ticker?instId=${encodeURIComponent(instrument)}`,
      {
        method: "GET",
        headers: { "accept": "application/json" },
        signal: AbortSignal.timeout(8000)
      }
    );
  } catch {
    return { ok: false, response: json({ ok: false, error: "MARKET_DATA_UNAVAILABLE" }, 502) };
  }

  if (!upstream.ok) {
    return { ok: false, response: json({ ok: false, error: "MARKET_DATA_UPSTREAM_ERROR" }, 502) };
  }

  let payload;
  try {
    payload = await upstream.json();
  } catch {
    return { ok: false, response: json({ ok: false, error: "INVALID_MARKET_DATA_RESPONSE" }, 502) };
  }

  const ticker = payload?.data?.[0];
  const bid = Number(ticker?.bidPx);
  const ask = Number(ticker?.askPx);
  const last = Number(ticker?.last);

  if (payload?.code !== "0" || !ticker || !Number.isFinite(bid) ||
      !Number.isFinite(ask) || bid <= 0 || ask <= 0 || bid > ask) {
    return { ok: false, response: json({ ok: false, error: "MARKET_DATA_NOT_FOUND_OR_INVALID" }, 502) };
  }

  return {
    ok: true,
    ticker: {
      bid,
      ask,
      last: Number.isFinite(last) && last > 0 ? last : null,
      timestamp: ticker.ts ?? null
    }
  };
}

function round(value) {
  return Number(value.toFixed(8));
}

export async function handleRequest(request, _env = {}, fetchImpl = fetch) {
  const url = new URL(request.url);

  if (request.method === "POST" && url.pathname === "/api/paper/simulate") {
    const declaredLength = Number(request.headers.get("content-length") ?? 0);
    if (declaredLength > 16384) return json({ ok: false, error: "REQUEST_BODY_TOO_LARGE" }, 413);
    let input;
    try {
      const raw = await request.text();
      if (raw.length > 16384) return json({ ok: false, error: "REQUEST_BODY_TOO_LARGE" }, 413);
      input = JSON.parse(raw);
    } catch {
      return json({ ok: false, error: "INVALID_JSON_BODY" }, 400);
    }
    try {
      return json({
        ok: true,
        ...simulatePaperPortfolio(input, { feeRate: PAPER_FEE_RATE, slippageRate: PAPER_SLIPPAGE_RATE })
      });
    } catch (error) {
      return json({ ok: false, error: error.message || "PAPER_SIMULATION_FAILED" }, 400);
    }
  }

  if (request.method !== "GET") {
    return methodNotAllowed();
  }

  if (url.pathname === "/health") {
    return json({ ok: true, service: "okx-ai-agent-worker" });
  }

  if (url.pathname === "/api/status") {
    return json({
      ok: true,
      mode: "paper",
      readOnly: true,
      marketData: "public-read-only",
      paperTrading: true,
      demoExecutionEnabled: false,
      orderWritesEnabled: false,
      liveTradingEnabled: false,
      persistentOrderStorage: false
    });
  }

  if (url.pathname === "/api/paper/status") {
    return json({
      ok: true,
      mode: "paper",
      enabled: true,
      execution: false,
      orderWrites: false,
      persistentPositions: false,
      note: "Paper-only estimates. No orders are submitted and no positions are persisted."
    });
  }

  if (request.method === "GET" && url.pathname === "/api/signal") {
    const instrument = url.searchParams.get("instId") ?? "BTC-USDT";
    const bar = url.searchParams.get("bar") ?? "5m";
    const limit = Number(url.searchParams.get("limit") ?? 100);
    if (!INSTRUMENT_PATTERN.test(instrument)) return json({ ok: false, error: "INVALID_SPOT_INSTRUMENT" }, 400);
    if (!SIGNAL_BARS.has(bar)) return json({ ok: false, error: "INVALID_CANDLE_BAR" }, 400);
    if (!Number.isInteger(limit) || limit < 30 || limit > 300) return json({ ok: false, error: "INVALID_CANDLE_LIMIT" }, 400);
    let upstream;
    try {
      upstream = await fetchImpl(
        `${MARKET_ORIGIN}/api/v5/market/candles?instId=${encodeURIComponent(instrument)}&bar=${encodeURIComponent(bar)}&limit=${limit}`,
        { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) }
      );
    } catch {
      return json({ ok: false, error: "CANDLE_DATA_UNAVAILABLE" }, 502);
    }
    if (!upstream.ok) return json({ ok: false, error: "CANDLE_UPSTREAM_ERROR" }, 502);
    let payload;
    try { payload = await upstream.json(); }
    catch { return json({ ok: false, error: "INVALID_CANDLE_RESPONSE" }, 502); }
    try {
      return json({ ok: true, ...analyzeOkxSpotSignal(payload, instrument, bar) });
    } catch (error) {
      return json({ ok: false, error: error.message || "SIGNAL_ANALYSIS_FAILED" }, 502);
    }
  }

  if (request.method === "GET" && url.pathname === "/api/market/orderbook") {
    const instrument = url.searchParams.get("instId") ?? "BTC-USDT";
    const depth = Number(url.searchParams.get("sz") ?? 20);
    if (!INSTRUMENT_PATTERN.test(instrument)) {
      return json({ ok: false, error: "INVALID_SPOT_INSTRUMENT" }, 400);
    }
    if (!Number.isInteger(depth) || depth < 1 || depth > 50) {
      return json({ ok: false, error: "INVALID_ORDERBOOK_DEPTH" }, 400);
    }
    let upstream;
    try {
      upstream = await fetchImpl(
        `${MARKET_ORIGIN}/api/v5/market/books?instId=${encodeURIComponent(instrument)}&sz=${depth}`,
        { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) }
      );
    } catch {
      return json({ ok: false, error: "ORDERBOOK_UNAVAILABLE" }, 502);
    }
    if (!upstream.ok) return json({ ok: false, error: "ORDERBOOK_UPSTREAM_ERROR" }, 502);
    let payload;
    try { payload = await upstream.json(); }
    catch { return json({ ok: false, error: "INVALID_ORDERBOOK_RESPONSE" }, 502); }
    try {
      return json({
        ok: true,
        mode: "paper",
        ...analyzeOkxOrderBook(payload, instrument)
      });
    } catch (error) {
      return json({ ok: false, error: error.message || "ORDERBOOK_ANALYSIS_FAILED" }, 502);
    }
  }

  if (url.pathname === "/api/market/ticker" || url.pathname === "/api/paper/estimate") {
    const instrument = url.searchParams.get("instId") ?? "BTC-USDT";
    if (!INSTRUMENT_PATTERN.test(instrument)) {
      return json({ ok: false, error: "INVALID_SPOT_INSTRUMENT" }, 400);
    }

    if (url.pathname === "/api/paper/estimate") {
      const side = (url.searchParams.get("side") ?? "").toUpperCase();
      const quantity = Number(url.searchParams.get("qty"));
      if (side !== "BUY" && side !== "SELL") {
        return json({ ok: false, error: "SIDE_MUST_BE_BUY_OR_SELL" }, 400);
      }
      if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1000000) {
        return json({ ok: false, error: "INVALID_QUANTITY" }, 400);
      }
    }

    const result = await loadSpotTicker(instrument, fetchImpl);
    if (!result.ok) return result.response;

    if (url.pathname === "/api/market/ticker") {
      return json({
        ok: true,
        source: "OKX_PUBLIC_MARKET_DATA",
        readOnly: true,
        instrument,
        ticker: {
          last: result.ticker.last === null ? null : String(result.ticker.last),
          bidPx: String(result.ticker.bid),
          askPx: String(result.ticker.ask),
          timestamp: result.ticker.timestamp
        }
      });
    }

    const side = url.searchParams.get("side").toUpperCase();
    const quantity = Number(url.searchParams.get("qty"));
    const entryReference = side === "BUY" ? result.ticker.ask : result.ticker.bid;
    const exitReference = side === "BUY" ? result.ticker.bid : result.ticker.ask;
    const entryFill = entryReference * (1 + (side === "BUY" ? PAPER_SLIPPAGE_RATE : -PAPER_SLIPPAGE_RATE));
    const exitFill = exitReference * (1 + (side === "BUY" ? -PAPER_SLIPPAGE_RATE : PAPER_SLIPPAGE_RATE));
    const entryNotional = entryFill * quantity;
    const exitNotional = exitFill * quantity;
    const entryFee = entryNotional * PAPER_FEE_RATE;
    const exitFee = exitNotional * PAPER_FEE_RATE;
    const grossPnl = side === "BUY"
      ? (exitFill - entryFill) * quantity
      : (entryFill - exitFill) * quantity;
    const netPnl = grossPnl - entryFee - exitFee;

    return json({
      ok: true,
      mode: "paper",
      simulatedOnly: true,
      ordersSubmitted: false,
      positionsPersisted: false,
      instrument,
      side,
      quantity,
      quote: {
        bid: result.ticker.bid,
        ask: result.ticker.ask,
        timestamp: result.ticker.timestamp
      },
      assumptions: {
        feeRatePerSide: PAPER_FEE_RATE,
        slippageRatePerSide: PAPER_SLIPPAGE_RATE,
        feeRatePercent: PAPER_FEE_RATE * 100,
        slippageRatePercent: PAPER_SLIPPAGE_RATE * 100
      },
      estimate: {
        entryFillPrice: round(entryFill),
        exitFillPrice: round(exitFill),
        entryNotional: round(entryNotional),
        exitNotional: round(exitNotional),
        entryFee: round(entryFee),
        exitFee: round(exitFee),
        grossPnl: round(grossPnl),
        netPnl: round(netPnl)
      },
      disclaimer: "Illustrative immediate round-trip estimate using public bid/ask. Actual fees, liquidity, fills and slippage vary. This does not create an order or a persistent position."
    });
  }

  return json({ ok: false, error: "NOT_FOUND" }, 404);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  }
};
