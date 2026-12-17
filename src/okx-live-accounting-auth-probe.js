function response(status) {
  return new Response(null, {
    status,
    headers: {
      "cache-control": "no-store",
      "pragma": "no-cache",
      "x-content-type-options": "nosniff"
    }
  });
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

/**
 * Side-effect-free Preview-only credential parity probe.
 * It authenticates the scheduler without invoking accounting, OKX APIs,
 * Durable Objects, reviewer ledgers, or any order capability.
 */
export function createOkxLiveAccountingAuthProbeHandler() {
  return async function handle(request, env) {
    if (request?.method !== "POST") return response(405);

    const expected = env?.OKX_LIVE_ACCOUNTING_CRON_TOKEN;
    const authorization = request.headers?.get?.("authorization") ?? "";
    const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";

    if (typeof expected !== "string" || expected.length < 40 ||
        !constantTimeEqual(supplied, expected)) {
      return response(404);
    }

    if (env?.OKX_LIVE_ACCOUNTING_CRON_ENABLED !== "true" ||
        env?.OKX_LIVE_EXECUTION_SCOPE_ID !== "okx-live-execution-preview-v1") {
      return response(503);
    }

    return response(204);
  };
}
