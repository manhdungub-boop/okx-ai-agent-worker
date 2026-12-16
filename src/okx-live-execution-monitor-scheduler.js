const MONITOR_PATH = "/api/internal/live/execution/reconcile/cron";
const INTERNAL_ORIGIN = "https://okx-live-monitor-sandbox.internal";

function fail(code) {
  throw new Error(code);
}

/**
 * Dedicated scheduler has no OKX credentials or exchange-order capability.
 * It can reach the isolated monitor only through a Cloudflare service binding.
 * Public Preview URLs and global fetch are deliberately not supported.
 */
export async function runOkxLiveExecutionMonitorScheduler(env) {
  const service = env?.LIVE_MONITOR_SANDBOX;
  if (typeof service?.fetch !== "function" ||
      typeof env?.CRON_TOKEN !== "string" || env.CRON_TOKEN.length < 40) {
    fail("LIVE_EXECUTION_MONITOR_SCHEDULER_CONFIG_INVALID");
  }

  const request = new Request(`${INTERNAL_ORIGIN}${MONITOR_PATH}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.CRON_TOKEN}`,
      "content-type": "application/json"
    },
    body: "{}",
    redirect: "manual"
  });

  const response = await service.fetch(request);
  if ([301, 302, 303, 307, 308].includes(response?.status)) {
    fail("LIVE_EXECUTION_MONITOR_SCHEDULER_REDIRECT_REJECTED");
  }

  let body;
  try {
    body = await response.json();
  } catch {
    fail("LIVE_EXECUTION_MONITOR_SCHEDULER_RESPONSE_INVALID");
  }

  if (!response.ok || !body ||
      !["RECONCILED", "NOT_DUE"].includes(body.status) ||
      body.mode !== "live" || body.readOnly !== true ||
      body.exchangeOrderWrites !== false ||
      body.attentionRequired !== false ||
      !Number.isSafeInteger(body.checked) || body.checked < 0 || body.checked > 5) {
    fail("LIVE_EXECUTION_MONITOR_SCHEDULER_UNHEALTHY");
  }

  return Object.freeze({
    status: body.status,
    checked: body.checked,
    readOnly: true,
    exchangeOrderWrites: false
  });
}

export default {
  async scheduled(controller, env) {
    const result = await runOkxLiveExecutionMonitorScheduler(env);
    console.log("LIVE_EXECUTION_MONITOR_CRON_OK", result);
    return result;
  }
};
