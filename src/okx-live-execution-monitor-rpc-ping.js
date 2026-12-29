function json(body, status) {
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

/**
 * Authenticated, side-effect-free RPC probe for the isolated Preview Worker.
 * It invokes only verifyExecutionMonitorRpc; it never touches the execution
 * ledger, reconciler, OKX client, or Cron runner.
 */
export function createOkxLiveExecutionMonitorRpcPingHandler({ getLedgerStub } = {}) {
  if (typeof getLedgerStub !== "function") throw new TypeError("LIVE_EXECUTION_MONITOR_RPC_PING_STUB_REQUIRED");
  return async function handle(request, env, context) {
    if (request?.method !== "GET") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
    const expected = env?.OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN;
    const authorization = request.headers?.get?.("authorization") ?? "";
    const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (typeof expected !== "string" || expected.length < 40 || !constantTimeEqual(supplied, expected)) {
      return json({ error: "NOT_FOUND" }, 404);
    }
    if (env?.OKX_LIVE_EXECUTION_SCOPE_ID !== "okx-live-execution-preview-v1") {
      return json({ error: "LIVE_EXECUTION_SCOPE_REQUIRED" }, 503);
    }
    try {
      const stub = getLedgerStub(env, context);
      if (!stub || typeof stub.verifyExecutionMonitorRpc !== "function") {
        return json({ error: "LIVE_EXECUTION_MONITOR_RPC_UNAVAILABLE" }, 503);
      }
      const result = await stub.verifyExecutionMonitorRpc({ internalRpcSecret: supplied });
      if (!result || result.status !== "OK" || result.mode !== "live" ||
          result.scopeId !== env.OKX_LIVE_EXECUTION_SCOPE_ID ||
          result.readOnly !== true || result.exchangeOrderWrites !== false) {
        return json({ error: "LIVE_EXECUTION_MONITOR_RPC_RESULT_INVALID" }, 503);
      }
      return json({
        status: "OK",
        rpc: "connected",
        mode: "live",
        scopeId: result.scopeId,
        readOnly: true,
        exchangeOrderWrites: false
      }, 200);
    } catch {
      // Do not expose Durable Object or account details in diagnostics.
      return json({ error: "LIVE_EXECUTION_MONITOR_RPC_UNAVAILABLE" }, 503);
    }
  };
}
