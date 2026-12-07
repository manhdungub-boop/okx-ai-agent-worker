const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};

const MARKET_ORIGIN = "https://www.okx.com";
const INSTRUMENT_PATTERN = /^[A-Z0-9]{2,20}-[A-Z0-9]{2,20}(?:-[A-Z0-9]{2,20})?$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS
  });
}

function methodNotAllowed() {
  return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
}

export async function handleRequest(request, _env = {}, fetchImpl = fetch) {
  const url = new URL(request.url);

  if (request.method !== "GET" && request.method !== "HEAD") {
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
      note: "Paper-only preview. No exchange orders are submitted or persisted."
    });
  }

  if (url.pathname === "/api/market/ticker") {
    const instrument = url.searchParams.get("instId") ?? "BTC-USDT";
    if (!INSTRUMENT_PATTERN.test(instrument)) {
      return json({ ok: false, error: "INVALID_INSTRUMENT" }, 400);
    }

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
      return json({ ok: false, error: "MARKET_DATA_UNAVAILABLE" }, 502);
    }

    if (!upstream.ok) {
      return json({ ok: false, error: "MARKET_DATA_UPSTREAM_ERROR" }, 502);
    }

    let payload;
    try {
      payload = await upstream.json();
    } catch {
      return json({ ok: false, error: "INVALID_MARKET_DATA_RESPONSE" }, 502);
    }

    if (payload?.code !== "0" || !Array.isArray(payload.data) || payload.data.length === 0) {
      return json({ ok: false, error: "MARKET_DATA_NOT_FOUND" }, 502);
    }

    const ticker = payload.data[0];
    return json({
      ok: true,
      source: "OKX_PUBLIC_MARKET_DATA",
      readOnly: true,
      instrument,
      ticker: {
        last: ticker.last ?? null,
        bidPx: ticker.bidPx ?? null,
        askPx: ticker.askPx ?? null,
        timestamp: ticker.ts ?? null
      }
    });
  }

  return json({ ok: false, error: "NOT_FOUND" }, 404);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  }
};
