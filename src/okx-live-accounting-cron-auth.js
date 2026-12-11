function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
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
 * Server-to-server entrypoint for a separate non-production Cron Worker.
 * It can only invoke the existing read-only accounting refresh. It never
 * exposes the reviewer sync handler or any order-write capability.
 */
export function createOkxLiveAccountingCronAuthHandler({ runCron } = {}) {
  if (typeof runCron !== "function") throw new TypeError("LIVE_ACCOUNTING_CRON_RUNNER_REQUIRED");
  return async function handle(request, env) {
    if (request?.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
    const expected = env?.OKX_LIVE_ACCOUNTING_CRON_TOKEN;
    const authorization = request.headers?.get?.("authorization") ?? "";
    const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (typeof expected !== "string" || expected.length < 40 || !constantTimeEqual(supplied, expected)) {
      return json({ error: "NOT_FOUND" }, 404);
    }
    if (env?.OKX_LIVE_ACCOUNTING_CRON_ENABLED !== "true" ||
        env?.OKX_LIVE_EXECUTION_SCOPE_ID !== "okx-live-execution-preview-v1") {
      return json({ error: "LIVE_ACCOUNTING_CRON_NOT_ENABLED" }, 503);
    }
    let result;
    try { result = await runCron(env); }
    catch (error) {
      const code = /^[A-Z0-9_]{1,64}$/.test(error?.message ?? "") ? error.message : "LIVE_ACCOUNTING_CRON_FAILED";
      return json({ status: "FAILED", mode: "live", readOnly: true, exchangeOrderWrites: false, error: code }, 503);
    }
    if (result?.status !== "OK") {
      const code = /^[A-Z0-9_]{1,64}$/.test(result?.diagnosticCode ?? "") ? result.diagnosticCode : null;
      return json({
        status: result?.status === "INCOMPLETE" ? "INCOMPLETE" : "FAILED",
        mode: "live", readOnly: true, exchangeOrderWrites: false,
        completedPnlStreams: Number.isSafeInteger(result?.completedPnlStreams) ? result.completedPnlStreams : 0,
        diagnosticCode: code
      }, 503);
    }
    return json({
      status: "OK", mode: "live", readOnly: true, exchangeOrderWrites: false,
      completedPnlStreams: Number.isSafeInteger(result.completedPnlStreams) ? result.completedPnlStreams : 0,
      equitySnapshotRecorded: result.equitySnapshotRecorded === true,
      equitySnapshotDuplicate: result.equitySnapshotDuplicate === true,
      latestEquitySnapshotAt: Number.isSafeInteger(result.latestEquitySnapshotAt) ? result.latestEquitySnapshotAt : null
    }, 200);
  };
}
