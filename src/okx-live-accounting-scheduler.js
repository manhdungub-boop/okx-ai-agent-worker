const PREVIEW_ACCOUNTING_URL = "https://preview-live-execution-runtime-v1-20261210-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron";

function fail(code) { throw new Error(code); }

/**
 * The dedicated scheduler Worker has no OKX credentials or order capability.
 * It forwards one token-authenticated request to the isolated Preview, where
 * the GET-only OKX accounting importer and separate Live ledger reside.
 */
export async function runOkxLiveAccountingCronWorker(env, fetchImpl = globalThis.fetch) {
  if (env?.PREVIEW_URL !== PREVIEW_ACCOUNTING_URL ||
      typeof env?.CRON_TOKEN !== "string" || env.CRON_TOKEN.length < 40 ||
      typeof fetchImpl !== "function") {
    fail("LIVE_ACCOUNTING_CRON_CONFIG_INVALID");
  }
  const response = await fetchImpl(PREVIEW_ACCOUNTING_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${env.CRON_TOKEN}`, "content-type": "application/json" },
    body: "{}",
    redirect: "error"
  });
  let body;
  try { body = await response.json(); }
  catch { fail("LIVE_ACCOUNTING_CRON_RESPONSE_INVALID"); }
  if (!response.ok || body?.status !== "OK" || body?.mode !== "live" ||
      body?.readOnly !== true || body?.exchangeOrderWrites !== false ||
      body?.completedPnlStreams !== 4) {
    fail("LIVE_ACCOUNTING_CRON_UNHEALTHY");
  }
  return Object.freeze({ status: "OK", completedPnlStreams: 4 });
}

export default {
  async scheduled(controller, env) {
    const result = await runOkxLiveAccountingCronWorker(env);
    console.log("LIVE_ACCOUNTING_CRON_OK", { completedPnlStreams: result.completedPnlStreams });
    return result;
  }
};
