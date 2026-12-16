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

/** Server-to-server endpoint for the isolated Preview reconciliation runner. */
export function createOkxLiveExecutionMonitorCronAuthHandler({ runCron } = {}) {
  if (typeof runCron !== "function") throw new TypeError("LIVE_EXECUTION_MONITOR_CRON_RUNNER_REQUIRED");
  return async function handle(request, env, context) {
    if (request?.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
    const expected = env?.OKX_LIVE_EXECUTION_MONITOR_CRON_TOKEN;
    const authorization = request.headers?.get?.("authorization") ?? "";
    const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (typeof expected !== "string" || expected.length < 40 || !constantTimeEqual(supplied, expected)) {
      return json({ error: "NOT_FOUND" }, 404);
    }
    if (env?.OKX_LIVE_EXECUTION_MONITOR_CRON_ENABLED !== "true" ||
        env?.OKX_LIVE_EXECUTION_SCOPE_ID !== "okx-live-execution-preview-v1") {
      return json({ error: "LIVE_EXECUTION_MONITOR_CRON_NOT_ENABLED" }, 503);
    }
    let result;
    try { result = await runCron(env, context); }
    catch (error) {
      // Never echo upstream or thrown messages; they may contain account data.
      return json({
        status: "FAILED", mode: "live", readOnly: true,
        exchangeOrderWrites: false, error: "LIVE_EXECUTION_MONITOR_CRON_FAILED"
      }, 503);
    }
    if (!result || !["RECONCILED", "NOT_DUE", "ATTENTION_REQUIRED"].includes(result.status) ||
        result.mode !== "live" || result.readOnly !== true ||
        result.exchangeOrderWrites !== false ||
        !Number.isSafeInteger(result.checked) || result.checked < 0 || result.checked > 5) {
      return json({
        status: "FAILED", mode: "live", readOnly: true,
        exchangeOrderWrites: false, error: "LIVE_EXECUTION_MONITOR_RESULT_INVALID"
      }, 503);
    }
    const attentionRequired = result.status === "ATTENTION_REQUIRED";
    return json({
      status: result.status,
      mode: "live",
      readOnly: true,
      exchangeOrderWrites: false,
      checked: result.checked,
      attentionRequired
    }, attentionRequired ? 503 : 200);
  };
}
