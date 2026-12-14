const PREVIEW_PATH = "/api/internal/live/execution/reconcile/cron";
// Cloudflare branch Preview hostnames retain the branch prefix (for example,
// preview-... or feat-...). Keep the worker suffix and endpoint path exact.
const ALLOWED_PREVIEW_HOST = /^(?:okx-ai-agent-preview|(?:[a-f0-9]{8}|(?:preview|feat|fix)-[a-z0-9-]+)-okx-ai-agent-preview)\.okx-ai-agent-preview\.workers\.dev$/;

function fail(code) { throw new Error(code); }

function resolvePreviewUrl(value) {
  if (typeof value !== "string" || value.length > 512) fail("LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID");
  let target;
  try { target = new URL(value); } catch { fail("LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID"); }
  if (target.protocol !== "https:" || !ALLOWED_PREVIEW_HOST.test(target.hostname) ||
      target.port !== "" || target.username !== "" || target.password !== "" ||
      target.pathname !== PREVIEW_PATH || target.search !== "" || target.hash !== "") {
    fail("LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID");
  }
  return target.href;
}

/**
 * Dedicated scheduler has no OKX credentials or exchange-order capability.
 * It forwards one authenticated POST to the isolated Preview Worker.
 */
export async function runOkxLiveExecutionMonitorScheduler(env, fetchImpl = globalThis.fetch) {
  const previewUrl = resolvePreviewUrl(env?.PREVIEW_URL);
  if (typeof env?.CRON_TOKEN !== "string" || env.CRON_TOKEN.length < 40 ||
      typeof fetchImpl !== "function") {
    fail("LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID");
  }
  const response = await fetchImpl(previewUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${env.CRON_TOKEN}`, "content-type": "application/json" },
    body: "{}",
    redirect: "manual"
  });
  if ([301, 302, 303, 307, 308].includes(response?.status)) fail("LIVE_EXECUTION_MONITOR_SCHEDULER_REDIRECT_REJECTED");
  let body;
  try { body = await response.json(); }
  catch { fail("LIVE_EXECUTION_MONITOR_SCHEDULER_RESPONSE_INVALID"); }
  if (!response.ok || !body ||
      !["RECONCILED", "NOT_DUE"].includes(body.status) ||
      body.mode !== "live" || body.readOnly !== true ||
      body.exchangeOrderWrites !== false || body.attentionRequired !== false ||
      !Number.isSafeInteger(body.checked) || body.checked < 0 || body.checked > 5) {
    fail("LIVE_EXECUTION_MONITOR_SCHEDULER_UNHEALTHY");
  }
  return Object.freeze({ status: body.status, checked: body.checked, readOnly: true, exchangeOrderWrites: false });
}

export default {
  async scheduled(controller, env) {
    const result = await runOkxLiveExecutionMonitorScheduler(env);
    console.log("LIVE_EXECUTION_MONITOR_CRON_OK", result);
    return result;
  }
};
