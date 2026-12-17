const PREVIEW_AUTH_PROBE_PATH = "/api/internal/live/accounting/auth-probe";
const PREVIEW_ACCOUNTING_PATH = "/api/internal/live/accounting/cron";
const PREVIEW_ACCOUNTING_ORIGIN = "https://okx-ai-agent-preview.internal";

function fail(code, metadata = {}) {
  const error = new Error(code);
  error.code = code;
  Object.assign(error, metadata);
  throw error;
}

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

  const authProbeRequest = new Request(PREVIEW_ACCOUNTING_ORIGIN + PREVIEW_AUTH_PROBE_PATH, {
    method: "POST",
    headers: { authorization: "Bearer " + env.CRON_TOKEN },
    redirect: "manual"
  });

  let authProbeResponse;
  try {
    authProbeResponse = await service.fetch(authProbeRequest);
  } catch {
    fail("LIVE_ACCOUNTING_CRON_AUTH_PROBE_FETCH_FAILED");
  }
  if (authProbeResponse?.status !== 204) {
    fail("LIVE_ACCOUNTING_CRON_AUTH_PROBE_FAILED", {
      upstreamStatus: authProbeResponse?.status,
      upstreamContentType: authProbeResponse?.headers?.get("content-type") || undefined
    });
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

  let response;
  try {
    response = await service.fetch(request);
  } catch {
    fail("LIVE_ACCOUNTING_CRON_SERVICE_FETCH_FAILED");
  }

  const upstreamContentType = response?.headers?.get("content-type") || undefined;
  if ([301, 302, 303, 307, 308].includes(response?.status)) {
    fail("LIVE_ACCOUNTING_CRON_REDIRECT_REJECTED", {
      upstreamStatus: response.status,
      upstreamContentType
    });
  }

  let body;
  try {
    body = await response.json();
  } catch {
    fail("LIVE_ACCOUNTING_CRON_RESPONSE_INVALID", {
      upstreamStatus: response?.status,
      upstreamContentType
    });
  }

  if (!response.ok || body?.status !== "OK" || body?.mode !== "live" ||
      body?.readOnly !== true || body?.exchangeOrderWrites !== false ||
      body?.completedPnlStreams !== 4) {
    fail("LIVE_ACCOUNTING_CRON_UNHEALTHY", {
      upstreamStatus: response?.status,
      upstreamContentType
    });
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
    try {
      const result = await runOkxLiveAccountingCronWorker(env);
      console.log("LIVE_ACCOUNTING_CRON_OK", {
        completedPnlStreams: result.completedPnlStreams,
        equitySnapshotRecorded: result.equitySnapshotRecorded,
        equitySnapshotDuplicate: result.equitySnapshotDuplicate,
        latestEquitySnapshotAt: result.latestEquitySnapshotAt,
        equitySnapshotAgeMs: result.equitySnapshotAgeMs
      });
      return result;
    } catch (error) {
      const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,80}$/.test(error.code)
        ? error.code
        : "LIVE_ACCOUNTING_CRON_UNEXPECTED_FAILURE";
      const upstreamStatus = Number.isInteger(error?.upstreamStatus)
        ? error.upstreamStatus
        : undefined;
      const upstreamContentType = typeof error?.upstreamContentType === "string"
        ? error.upstreamContentType.slice(0, 80)
        : undefined;
      console.error("LIVE_ACCOUNTING_CRON_FAILED", {
        code,
        ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
        ...(upstreamContentType === undefined ? {} : { upstreamContentType })
      });
      throw error;
    }
  }
};
