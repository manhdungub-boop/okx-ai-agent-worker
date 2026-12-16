function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer"
    }
  });
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

const REQUIRED_STREAMS = Object.freeze([
  "okx_live_fills:BTC-USDT-SWAP",
  "okx_live_fills:ETH-USDT-SWAP",
  "okx_live_funding:BTC-USDT-SWAP",
  "okx_live_funding:ETH-USDT-SWAP"
]);

/**
 * Authenticated diagnostic for the isolated Preview ledger.
 * Uses a dedicated diagnostics credential, never the Cron credential.
 * Calls SELECT-only ledger getters; it never runs reconciliation, imports PnL,
 * changes a checkpoint, or enables the monitor Cron.
 */
export function createOkxLiveExecutionMonitorDiagnosticsHandler({ getLedger } = {}) {
  if (typeof getLedger !== "function") throw new TypeError("LIVE_EXECUTION_MONITOR_DIAGNOSTICS_LEDGER_REQUIRED");

  return async function handleDiagnostics(request, env, context) {
    if (request?.method !== "GET") return json({ error: "METHOD_NOT_ALLOWED" }, 405);

    const expected = env?.OKX_LIVE_EXECUTION_MONITOR_DIAGNOSTICS_TOKEN;
    const authorization = request.headers?.get?.("authorization") ?? "";
    const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (typeof expected !== "string" || expected.length < 40 || !constantTimeEqual(supplied, expected)) {
      return json({ error: "NOT_FOUND" }, 404);
    }

    if (env?.OKX_LIVE_EXECUTION_SCOPE_ID !== "okx-live-execution-preview-v1") {
      return json({ error: "LIVE_EXECUTION_SCOPE_INVALID" }, 503);
    }

    try {
      const ledger = getLedger(env, context);
      const requiredMethods = [
        "getExecutionFreeze",
        "getExecutionInitialEquityBaseline",
        "getExecutionNextReconciliationAt",
        "getExecutionStrategyImportStreams"
      ];
      if (!ledger || requiredMethods.some(name => typeof ledger[name] !== "function")) {
        throw new Error("LIVE_EXECUTION_LEDGER_READ_METHODS_REQUIRED");
      }

      const [freeze, baseline, nextReconciliationAt, streams] = await Promise.all([
        ledger.getExecutionFreeze(),
        ledger.getExecutionInitialEquityBaseline(),
        ledger.getExecutionNextReconciliationAt(),
        ledger.getExecutionStrategyImportStreams()
      ]);
      if (!freeze || typeof freeze.frozen !== "boolean" || !Array.isArray(streams)) {
        throw new Error("LIVE_EXECUTION_LEDGER_DIAGNOSTIC_SHAPE_INVALID");
      }

      const completed = REQUIRED_STREAMS.filter(key =>
        streams.some(stream => stream?.streamKey === key && stream.complete === true)
      ).length;

      return json({
        status: "OK",
        mode: "live",
        readOnly: true,
        exchangeOrderWrites: false,
        cronEnabled: env?.OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED === "true",
        ledger: {
          reachable: true,
          frozen: freeze.frozen,
          initialEquityBaselinePresent: baseline !== null,
          nextReconciliationScheduled: Number.isSafeInteger(nextReconciliationAt),
          requiredPnlStreams: REQUIRED_STREAMS.length,
          completedPnlStreams: completed
        }
      });
    } catch {
      return json({
        status: "FAILED",
        mode: "live",
        readOnly: true,
        exchangeOrderWrites: false,
        error: "LIVE_EXECUTION_LEDGER_DIAGNOSTICS_UNAVAILABLE"
      }, 503);
    }
  };
}
