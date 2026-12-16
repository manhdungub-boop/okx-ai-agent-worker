const PREVIEW_ACCOUNTING_PATH = "/api/internal/live/accounting/cron";
const PREVIEW_ACCOUNTING_ORIGIN = "https://okx-ai-agent-preview.internal";

function fail(code) { throw new Error(code); }

/**
 * The dedicated scheduler has no OKX credentials or exchange-order capability.
 * It reaches the isolated Preview Worker only through a private service binding.
 * Public workers.dev URLs and global fetch are deliberately not used.
 */
export async function runOkxLiveAccountingCronWorker(env, clock = () => Date.now(), maxEquitySnapshotAgeMs = 60000) {
  const service = env?.LIVE_ACCOUNTING_PREVIEW;
  if (typeof service?.fetch !== "function" ||
      typeof env?.CRON_TOKEN !== "string" || env.CRON_TOKEN.length < 40 ||
      typeof clock !== "function" ||
      !Number.isSafeInteger(maxEquitySnapshotAgeMs) || maxEquitySnapshotAgeMs < 1) {
    fail("LIVE_ACCOUNTING_CRON_CONFIG_INVALID");
  }

  const request = new Request(PREVIEW_ACCOUNTING_ORIGIN + PREVIEW_ACCOUNTING_PATH, {
    method: "POST",
    headers: {
      authorization: "Bearer " + env.CRON_TOKEN,
      "content-type": "application/json"
    },
    body: "{}",
    redirect: "manual"
  });
  const response = await service.fetch(request);
  if ([301, 302, 303, 307, 308].includes(response?.status)) {
    fail("LIVE_ACCOUNTING_CRON_REDIRECT_REJECTED");
  }

  let body;
  try { body = await response.json(); }
  catch { fail("LIVE_ACCOUNTING_CRON_RESPONSE_INVALID"); }

  if (!response.ok || body?.status !== "OK" || body?.mode !== "live" ||
      body?.readOnly !== true || body?.exchangeOrderWrites !== false ||
      body?.completedPnlStreams !== 4) {
    fail("LIVE_ACCOUNTING_CRON_UNHEALTHY");
  }

  const now = clock();
  const latestEquitySnapshotAt = body?.latestEquitySnapshotAt;
  const equitySnapshotRecorded = body?.equitySnapshotRecorded === true;
  const equitySnapshotDuplicate = body?.equitySnapshotDuplicate === true;
  if (!Number.isSafeInteger(now) || now <= 0 ||
      !Number.isSafeInteger(latestEquitySnapshotAt) || latestEquitySnapshotAt <= 0 ||
      latestEquitySnapshotAt > now || now - latestEquitySnapshotAt > maxEquitySnapshotAgeMs ||
      (!equitySnapshotRecorded && !equitySnapshotDuplicate)) {
    fail("LIVE_EQUITY_SNAPSHOT_UNAVAILABLE_OR_STALE");
  }

  return Object.freeze({
    status: "OK",
    completedPnlStreams: 4,
    equitySnapshotRecorded,
    equitySnapshotDuplicate,
    latestEquitySnapshotAt,
    equitySnapshotAgeMs: now - latestEquitySnapshotAt
  });
}

export default {
  async scheduled(controller, env) {
    const result = await runOkxLiveAccountingCronWorker(env);
    console.log("LIVE_ACCOUNTING_CRON_OK", {
      completedPnlStreams: result.completedPnlStreams,
      equitySnapshotRecorded: result.equitySnapshotRecorded,
      equitySnapshotDuplicate: result.equitySnapshotDuplicate,
      latestEquitySnapshotAt: result.latestEquitySnapshotAt,
      equitySnapshotAgeMs: result.equitySnapshotAgeMs
    });
    return result;
  }
};
