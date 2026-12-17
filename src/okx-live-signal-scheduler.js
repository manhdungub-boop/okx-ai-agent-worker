export { OkxLiveSignalDedupeCoordinator } from "./okx-live-signal-dedupe.js";

const PREVIEW_ORIGIN = "https://okx-ai-agent-preview.internal";
const SIGNAL_PATH = "/api/internal/live/market/signals/cron";
const DEDUPE_WINDOW_MS = 6 * 60 * 60 * 1000;
const DEDUPE_OBJECT_NAME = "okx-live-signal-dedupe-v1";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function isFinitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isQualifyingSignal(item) {
  const plan = item?.riskPlan;
  return ["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(item?.instrumentId) &&
    item?.alert === "WATCH_LONG_SETUP" &&
    item?.signal?.signal === "BULLISH_SETUP" &&
    item?.market?.marketDataAgeMs >= 0 && item.market.marketDataAgeMs <= 30000 &&
    plan?.status === "SCENARIO_ONLY" &&
    plan?.side === "long" && plan?.entryType === "limit_reference" &&
    plan?.executionEligible === false &&
    plan?.marginMode === "isolated" && plan?.leverageCap === 2 &&
    isFinitePositive(plan.entryPrice) &&
    isFinitePositive(plan.stopLoss) &&
    isFinitePositive(plan.takeProfit) &&
    isFinitePositive(plan.contractSize) &&
    isFinitePositive(plan.notionalUsdt) && plan.notionalUsdt <= 25 &&
    isFinitePositive(plan.estimatedTotalRiskUsdt) && plan.estimatedTotalRiskUsdt <= 0.25 &&
    typeof plan.rewardRisk === "number" && Number.isFinite(plan.rewardRisk) &&
    plan.rewardRisk >= 1.5 &&
    item?.execution?.eligible === false &&
    item?.execution?.ordersSubmitted === false;
}


function hasFreshMarketData(item, now) {
  const timestamp = item?.market?.marketDataTimestamp;
  return Number.isSafeInteger(now) && now > 0 &&
    Number.isSafeInteger(timestamp) && timestamp > 0 &&
    timestamp <= now && now - timestamp <= 30000;
}

function formatAlert(item, scannedAt) {
  const plan = item.riskPlan;
  return [
    "⚠️ OKX AI Agent — TÍN HIỆU CẦN BẠN XEM XÉT",
    "Cặp: " + item.instrumentId,
    "Khung: 5 phút",
    "Entry tham chiếu: " + plan.entryPrice,
    "Stop Loss: " + plan.stopLoss,
    "Take Profit: " + plan.takeProfit,
    "Khối lượng hợp đồng: " + plan.contractSize,
    "Giá trị vị thế ước tính: " + plan.notionalUsdt + " USDT",
    "Rủi ro ước tính gồm dự phòng: " + plan.estimatedTotalRiskUsdt + " USDT",
    "R:R mô hình: " + plan.rewardRisk,
    "Thời điểm quét: " + new Date(scannedAt).toISOString(),
    "",
    "Đây chỉ là kịch bản tham khảo Preview. Chưa kiểm chứng đủ phí thực tế, trượt giá, khoảng đệm thanh lý và trạng thái tài khoản.",
    "KHÔNG tự đặt lệnh. Chờ bạn duyệt riêng trước mọi giao dịch."
  ].join("\n");
}

/**
 * Isolated signal scheduler. No OKX credentials, account API, order routes or signer.
 * It scans through a private Preview service binding and sends Telegram alerts only
 * for fully-qualified read-only scenarios. A Durable Object serializes alert claims atomically.
 */
export async function runOkxLiveSignalCronWorker(env, {
  fetchImpl = globalThis.fetch,
  clock = () => Date.now(),
  idGenerator = () => globalThis.crypto.randomUUID()
} = {}) {
  if (env?.OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED !== "true") {
    return Object.freeze({ status: "DISABLED", alertsSent: 0, ordersSubmitted: false });
  }
  const service = env?.SIGNAL_PREVIEW;
  const dedupeNamespace = env?.SIGNAL_DEDUPE_LOCK;
  if (typeof service?.fetch !== "function" ||
      typeof dedupeNamespace?.idFromName !== "function" ||
      typeof dedupeNamespace?.get !== "function" ||
      typeof env?.CRON_TOKEN !== "string" || env.CRON_TOKEN.length < 40 ||
      typeof env?.OKX_LIVE_SIGNAL_TELEGRAM_BOT_TOKEN !== "string" ||
      !env.OKX_LIVE_SIGNAL_TELEGRAM_BOT_TOKEN.trim() ||
      typeof env?.OKX_LIVE_SIGNAL_TELEGRAM_CHAT_ID !== "string" ||
      !env.OKX_LIVE_SIGNAL_TELEGRAM_CHAT_ID.trim() ||
      typeof fetchImpl !== "function" || typeof clock !== "function") {
    fail("LIVE_SIGNAL_CRON_CONFIG_INVALID");
  }

  const dedupeStub = dedupeNamespace.get(dedupeNamespace.idFromName(DEDUPE_OBJECT_NAME));
  if (typeof dedupeStub?.fetch !== "function") fail("LIVE_SIGNAL_DEDUPE_COORDINATOR_INVALID");

  async function dedupe(action, key, claimId, errorCode, extra = {}) {
    let response;
    try {
      response = await dedupeStub.fetch("https://signal-dedupe.internal/" + action, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, key, claimId, ...extra })
      });
      const result = await response.json();
      if (!response.ok) fail(errorCode);
      return result;
    } catch {
      fail(errorCode);
    }
  }

  const request = new Request(PREVIEW_ORIGIN + SIGNAL_PATH, {
    method: "POST",
    headers: { authorization: "Bearer " + env.CRON_TOKEN },
    redirect: "manual"
  });
  let response;
  try {
    response = await service.fetch(request);
  } catch {
    fail("LIVE_SIGNAL_PREVIEW_FETCH_FAILED");
  }
  if ([301, 302, 303, 307, 308].includes(response?.status)) fail("LIVE_SIGNAL_PREVIEW_REDIRECT_REJECTED");
  let payload;
  try {
    payload = await response.json();
  } catch {
    fail("LIVE_SIGNAL_PREVIEW_RESPONSE_INVALID");
  }
  if (!response.ok || payload?.mode !== "live" || payload?.readOnly !== true ||
      payload?.authenticated !== false || payload?.ordersSubmitted !== false ||
      payload?.executionEnabled !== false || !Array.isArray(payload?.results)) {
    fail("LIVE_SIGNAL_PREVIEW_RESPONSE_UNHEALTHY");
  }

  const now = clock();
  if (!Number.isSafeInteger(now) || now <= 0 ||
      !Number.isSafeInteger(payload.scannedAt) || payload.scannedAt <= 0 ||
      payload.scannedAt > now || now - payload.scannedAt > 60000) {
    fail("LIVE_SIGNAL_SCAN_TIMESTAMP_INVALID");
  }

  let alertsSent = 0;
  let alertsSuppressed = 0;
  for (const item of payload.results) {
    if (!isQualifyingSignal(item)) continue;

    // Recheck the per-instrument market timestamp, not only the aggregate scan
    // timestamp. The second check runs immediately before Telegram delivery.
    const initialNow = clock();
    if (!hasFreshMarketData(item, initialNow)) continue;

    // A stable key gives a rolling six-hour cooldown rather than fixed epoch
    // buckets, which could otherwise permit duplicate alerts at bucket edges.
    const dedupeKey = ["live-signal-v1", item.instrumentId, item.alert].join(":");
    let claimId;
    try {
      claimId = idGenerator();
    } catch {
      fail("LIVE_SIGNAL_CLAIM_ID_UNAVAILABLE");
    }
    if (typeof claimId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claimId)) {
      fail("LIVE_SIGNAL_CLAIM_ID_INVALID");
    }
    const claim = await dedupe("claim", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_CLAIM_FAILED");
    if (claim?.claimed !== true || claim?.claimId !== claimId) {
      alertsSuppressed += 1;
      continue;
    }

    const sendAt = clock();
    if (!hasFreshMarketData(item, sendAt)) {
      const released = await dedupe("release", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_RELEASE_FAILED");
      if (released?.released !== true) fail("LIVE_SIGNAL_DEDUPE_RELEASE_FAILED");
      alertsSuppressed += 1;
      continue;
    }

    // Only a successful atomic transition authorizes the external Telegram call.
    // A reclaimed or expired claimant cannot pass this ownership check.
    const started = await dedupe("begin_send", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_BEGIN_SEND_FAILED", {
      marketDataTimestamp: item.market.marketDataTimestamp
    });
    if (started?.started !== true || started?.state !== "sending") {
      alertsSuppressed += 1;
      continue;
    }

    const telegramUrl = "https://api.telegram.org/bot" +
      env.OKX_LIVE_SIGNAL_TELEGRAM_BOT_TOKEN + "/sendMessage";
    let telegramResponse;
    try {
      telegramResponse = await fetchImpl(telegramUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: env.OKX_LIVE_SIGNAL_TELEGRAM_CHAT_ID,
          text: formatAlert(item, payload.scannedAt),
          disable_web_page_preview: true
        }),
        redirect: "manual"
      });
    } catch {
      await dedupe("uncertain", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_UNCERTAIN_FAILED");
      fail("LIVE_SIGNAL_TELEGRAM_SEND_UNCERTAIN");
    }
    if ([301, 302, 303, 307, 308].includes(telegramResponse?.status)) {
      await dedupe("uncertain", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_UNCERTAIN_FAILED");
      fail("LIVE_SIGNAL_TELEGRAM_REDIRECT_REJECTED");
    }
    let telegramBody;
    try {
      telegramBody = await telegramResponse.json();
    } catch {
      await dedupe("uncertain", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_UNCERTAIN_FAILED");
      fail("LIVE_SIGNAL_TELEGRAM_RESPONSE_UNCERTAIN");
    }
    const conclusiveRejection = telegramBody?.ok === false &&
      (telegramResponse.ok === true ||
       (Number.isInteger(telegramResponse.status) &&
        telegramResponse.status >= 400 && telegramResponse.status < 500));
    if (conclusiveRejection) {
      // A parsed Telegram API rejection is conclusive. Preserve retry_after
      // (e.g. HTTP 429) without treating it as an ambiguous delivery.
      const retryAfterSeconds = Number.isSafeInteger(telegramBody?.parameters?.retry_after)
        ? Math.min(86400, Math.max(0, telegramBody.parameters.retry_after)) : 0;
      await dedupe("rejected", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_REJECTION_FAILED", {
        retryAfterSeconds
      });
      fail("LIVE_SIGNAL_TELEGRAM_SEND_FAILED");
    }
    if (!telegramResponse.ok || telegramBody?.ok !== true) {
      // A 5xx, malformed envelope, or contradictory response does not prove
      // non-delivery. Keep it fail-closed to avoid sending a duplicate.
      await dedupe("uncertain", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_UNCERTAIN_FAILED");
      fail("LIVE_SIGNAL_TELEGRAM_RESPONSE_UNCERTAIN");
    }

    const finalized = await dedupe("sent", dedupeKey, claimId, "LIVE_SIGNAL_DEDUPE_FINALIZE_FAILED");
    if (finalized?.updated !== true || finalized?.state !== "sent") {
      fail("LIVE_SIGNAL_DEDUPE_FINALIZE_FAILED");
    }
    alertsSent += 1;
  }

  return Object.freeze({
    status: "OK", scannedAt: payload.scannedAt,
    alertsSent, alertsSuppressed, ordersSubmitted: false, executionEnabled: false
  });
}

export default {
  async scheduled(controller, env) {
    try {
      const result = await runOkxLiveSignalCronWorker(env);
      console.log("LIVE_SIGNAL_CRON_RESULT", {
        status: result.status, alertsSent: result.alertsSent,
        alertsSuppressed: result.alertsSuppressed,
        ordersSubmitted: false
      });
      return result;
    } catch (error) {
      const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,80}$/.test(error.code)
        ? error.code : "LIVE_SIGNAL_CRON_UNEXPECTED_FAILURE";
      console.error("LIVE_SIGNAL_CRON_FAILED", { code });
      throw error;
    }
  }
};
