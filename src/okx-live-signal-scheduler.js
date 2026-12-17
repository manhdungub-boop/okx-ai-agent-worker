const PREVIEW_ORIGIN = "https://okx-ai-agent-preview.internal";
const SIGNAL_PATH = "/api/internal/live/market/signals/cron";
const DEDUPE_TTL_SECONDS = 6 * 60 * 60;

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

function signalKey(item) {
  // One alert per instrument and setup class per six-hour window keeps
  // notifications calm and KV writes far below the Free allowance.
  return ["live-signal-v1", item.instrumentId, item.alert].join(":");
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
 * for fully-qualified read-only scenarios. KV stores alert fingerprints for dedupe.
 */
export async function runOkxLiveSignalCronWorker(env, {
  fetchImpl = globalThis.fetch,
  clock = () => Date.now()
} = {}) {
  if (env?.OKX_LIVE_SIGNAL_SCAN_CRON_ENABLED !== "true") {
    return Object.freeze({ status: "DISABLED", alertsSent: 0, ordersSubmitted: false });
  }
  const service = env?.SIGNAL_PREVIEW;
  if (typeof service?.fetch !== "function" ||
      typeof env?.CRON_TOKEN !== "string" || env.CRON_TOKEN.length < 40 ||
      typeof env?.OKX_LIVE_SIGNAL_TELEGRAM_BOT_TOKEN !== "string" ||
      !env.OKX_LIVE_SIGNAL_TELEGRAM_BOT_TOKEN.trim() ||
      typeof env?.OKX_LIVE_SIGNAL_TELEGRAM_CHAT_ID !== "string" ||
      !env.OKX_LIVE_SIGNAL_TELEGRAM_CHAT_ID.trim() ||
      typeof env?.OKX_LIVE_SIGNAL_DEDUPE?.get !== "function" ||
      typeof env?.OKX_LIVE_SIGNAL_DEDUPE?.put !== "function" ||
      typeof env?.OKX_LIVE_SIGNAL_DEDUPE?.delete !== "function" ||
      typeof fetchImpl !== "function" || typeof clock !== "function") {
    fail("LIVE_SIGNAL_CRON_CONFIG_INVALID");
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
    const key = signalKey(item);
    let prior;
    try {
      prior = await env.OKX_LIVE_SIGNAL_DEDUPE.get(key);
    } catch {
      fail("LIVE_SIGNAL_DEDUPE_READ_FAILED");
    }
    if (prior !== null && prior !== undefined) {
      alertsSuppressed += 1;
      continue;
    }

    // Reserve before sending. If Telegram accepts the message but the subsequent
    // KV write fails, the reservation remains and suppresses a duplicate alert.
    // KV has no compare-and-set, so this is best-effort dedupe, not strict exactly-once.
    try {
      await env.OKX_LIVE_SIGNAL_DEDUPE.put(
        key,
        JSON.stringify({ state: "pending", reservedAt: now }),
        { expirationTtl: DEDUPE_TTL_SECONDS }
      );
    } catch {
      fail("LIVE_SIGNAL_DEDUPE_RESERVE_FAILED");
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
      // Delivery is uncertain after a transport failure. Keep the reservation
      // to avoid immediately sending a possible duplicate.
      fail("LIVE_SIGNAL_TELEGRAM_SEND_UNCERTAIN");
    }
    if ([301, 302, 303, 307, 308].includes(telegramResponse?.status)) {
      fail("LIVE_SIGNAL_TELEGRAM_REDIRECT_REJECTED");
    }
    let telegramBody;
    try {
      telegramBody = await telegramResponse.json();
    } catch {
      // A malformed response does not prove that Telegram rejected delivery.
      fail("LIVE_SIGNAL_TELEGRAM_RESPONSE_UNCERTAIN");
    }
    if (!telegramResponse.ok || telegramBody?.ok !== true) {
      try {
        await env.OKX_LIVE_SIGNAL_DEDUPE.delete(key);
      } catch {
        fail("LIVE_SIGNAL_DEDUPE_RELEASE_FAILED");
      }
      fail("LIVE_SIGNAL_TELEGRAM_SEND_FAILED");
    }

    try {
      await env.OKX_LIVE_SIGNAL_DEDUPE.put(
        key,
        JSON.stringify({ state: "sent", sentAt: now }),
        { expirationTtl: DEDUPE_TTL_SECONDS }
      );
    } catch {
      // The pending reservation intentionally remains as a fail-closed marker.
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
