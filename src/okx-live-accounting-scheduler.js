const PREVIEW_ACCOUNTING_PATH = "/api/internal/live/accounting/cron";
const ALLOWED_PREVIEW_HOST = /^(?:okx-ai-agent-preview|(?:[a-f0-9]{8}|preview-[a-z0-9-]+)-okx-ai-agent-preview)\.okx-ai-agent-preview\.workers\.dev$/;

function fail(code) { throw new Error(code); }

function resolvePreviewAccountingUrl(value) {
  if (typeof value !== "string" || value.length > 512) fail("LIVE_ACCOUNTING_CRON_CONFIG_INVALID");
  let target;
  try { target = new URL(value); } catch { fail("LIVE_ACCOUNTING_CRON_CONFIG_INVALID"); }
  if (target.protocol !== "https:" || !ALLOWED_PREVIEW_HOST.test(target.hostname) ||
      target.port !== "" || target.username !== "" || target.password !== "" ||
      target.pathname !== PREVIEW_ACCOUNTING_PATH || target.search !== "" || target.hash !== "") {
    fail("LIVE_ACCOUNTING_CRON_CONFIG_INVALID");
  }
  return target.href;
}

/**
 * The dedicated scheduler Worker has no OKX credentials or order capability.
 * It forwards one token-authenticated request to the isolated Preview, where
 * the GET-only OKX accounting importer and separate Live ledger reside.
 */
export async function runOkxLiveAccountingCronWorker(env, fetchImpl = globalThis.fetch, clock = () => Date.now(), maxEquitySnapshotAgeMs = 60000) {
  const previewAccountingUrl = resolvePreviewAccountingUrl(env?.PREVIEW_URL);
  if (typeof env?.CRON_TOKEN !== "string" || env.CRON_TOKEN.length < 40 ||
      typeof fetchImpl !== "function" || typeof clock !== "function" ||
      !Number.isSafeInteger(maxEquitySnapshotAgeMs) || maxEquitySnapshotAgeMs < 1) {
    fail("LIVE_ACCOUNTING_CRON_CONFIG_INVALID");
  }
  const response = await fetchImpl(previewAccountingUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${env.CRON_TOKEN}`, "content-type": "application/json" },
    body: "{}",
    redirect: "manual"
  });
  if ([301,302,303,307,308].includes(response?.status)) {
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
    status: "OK", completedPnlStreams: 4, equitySnapshotRecorded,
    equitySnapshotDuplicate, latestEquitySnapshotAt,
    equitySnapshotAgeMs: now - latestEquitySnapshotAt
  });
}

export default {
  async scheduled(controller, env) {
    const result = await runOkxLiveAccountingCronWorker(env);
    console.log("LIVE_ACCOUNTING_CRON_OK", { completedPnlStreams: result.completedPnlStreams, equitySnapshotRecorded: result.equitySnapshotRecorded, equitySnapshotDuplicate: result.equitySnapshotDuplicate, latestEquitySnapshotAt: result.latestEquitySnapshotAt, equitySnapshotAgeMs: result.equitySnapshotAgeMs });
    return result;
  }
};
