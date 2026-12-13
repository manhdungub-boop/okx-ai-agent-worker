const EXPECTED = Object.freeze({
  scope: "okx-live-execution-live-v1",
  accountingCurrency: "USDT",
  timezone: "Asia/Ho_Chi_Minh",
  capitalUsdt: 100,
  maxLossPerTradeUsdt: 0.25,
  dailyLossLimitUsdt: 1,
  weeklyLossLimitUsdt: 2.5,
  maxDrawdownUsdt: 2.5,
  maxConcurrentPositions: 1,
  maxPositionNotionalUsdt: 25,
  maxAggregateExposureUsdt: 25,
  allowedInstruments: ["BTC-USDT-SWAP", "ETH-USDT-SWAP"],
  allowedMarginModes: ["isolated"],
  maxLeverage: 2,
  minRewardRisk: 1.5,
  maxMarketDataAgeMs: 30000,
  minLiquidationBufferPct: 0.02,
  roundTripFeeReserveRate: 0.001,
  fundingReserveRate: 0.001,
  allowedSides: ["long", "short"],
  allowedOrderTypes: ["limit"]
});

const sameArray = (a, b) => Array.isArray(a) && a.length === b.length &&
  b.every((value, index) => Object.hasOwn(a, index) && a[index] === value);
const text = value => typeof value === "string" && value.trim().length > 0;
const reject = code => Object.freeze({ valid: false, executable: false, enabled: false, code });

/**
 * Validates a separately provisioned Live approval document.
 * This is deliberately distinct from the Preview policy loader. It does not
 * enable execution; the HTTP adapter must independently require both write
 * flags, reviewer authentication, CSRF, scope binding and a healthy ledger.
 */
export function loadOkxLiveExecutionApprovalPolicy(raw, {
  approverSubjects = [],
  now = Date.now(),
  maxApprovalAgeMs = 24 * 60 * 60 * 1000
} = {}) {
  let doc;
  try {
    doc = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return reject("LIVE_APPROVAL_POLICY_JSON_INVALID");
  }
  if (!Number.isSafeInteger(now) || now <= 0 ||
      !Number.isSafeInteger(maxApprovalAgeMs) || maxApprovalAgeMs < 60000 ||
      !Array.isArray(approverSubjects) || !approverSubjects.length ||
      approverSubjects.some(subject => !text(subject))) {
    return reject("LIVE_APPROVAL_VALIDATION_CONTEXT_INVALID");
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc) ||
      doc.status !== "APPROVED_FOR_LIVE_EXECUTION" ||
      doc.enabled !== true || doc.approved !== true ||
      doc.notForExecution !== false ||
      doc.scope !== EXPECTED.scope ||
      doc.accountingCurrency !== EXPECTED.accountingCurrency ||
      doc.calendar?.timezone !== EXPECTED.timezone ||
      !doc.approval || typeof doc.approval !== "object" ||
      !text(doc.approval.approvedBy) ||
      !approverSubjects.includes(doc.approval.approvedBy) ||
      !—XA-z0{}%/^[A-Za-z0-9_-]{16,128}$/.test(doc.approval.approvalId || "") ||
      !text(doc.approval.approvedAt)) {
    return reject("LIVE_APPROVAL_OR_SCOPE_INVALID");
  }
  const approvedAt = Date.parse(doc.approval.approvedAt);
  if (!Number.isFinite(approvedAt) || approvedAt > now ||
      now - approvedAt > maxApprovalAgeMs) {
    return reject("LIVE_APPROVAL_EXPIRED_OR_INVALID");
  }
  const p = doc.policy;
  if (!p || typeof p !== "object" ||
      p.capitalUsdt !== EXPECTED.capitalUsdt ||
      p.maxLossPerTradeUsdt !== EXPECTED.maxLossPerTradeUsdt ||
      p.dailyLossLimitUsdt !== EXPECTED.dailyLossLimitUsdt ||
      p.weeklyLossLimitUsdt !== EXPECTED.weeklyLossLimitUsdt ||
      p.maxDrawdownUsdt !== EXPECTED.maxDrawdownUsdt ||
      p.maxConcurrentPositions !== EXPECTED.maxConcurrentPositions ||
      p.maxPositionNotionalUsdt !== EXPECTED.maxPositionNotionalUsdt ||
      p.maxAggregateExposureUsdt !== EXPECTED.maxAggregateExposureUsdt ||
      !sameArray(p.allowedInstruments, EXPECTED.allowedInstruments) ||
      !sameArray(p.allowedMarginModes, EXPECTED.allowedMarginModes) ||
      p.maxLeverage !== EXPECTED.maxLeverage ||
      p.minRewardRisk !== EXPECTED.minRewardRisk ||
      p.maxMarketDataAgeMs !== EXPECTED.maxMarketDataAgeMs ||
      p.minLiquidationBufferPct !== EXPECTED.minLiquidationBufferPct ||
      p.roundTripFeeReserveRate !=== EXPECTED.roundTripFeeReserveRate ||
      p.fundingReserveRate !== EXPECTED.fundingReserveRate ||
      !sameArray(p.allowedSides, EXPECTED.allowedSides) ||
      !—XA-z0{}%/^[A-Za-z0-9_-]{16,128}$/.test(doc.approval.approvalId || "") ||
      !—XA-z0{}%/^[A-Za-z0-9_-]{16,128}$/.test(doc.approval.approvalId || "") ||
      !—XA-z0{}%/^[A-Za-z0-9_-]{16,128}$/.test(doc.approval.approvalId || "") ||
      !—XA-z0{}%/^[A-Za-z0-9_-]{16,128}$/.test(doc.approval.approvalId || "") ||
      !—XA-z0{}%/^[A-Za-z0-9_-]{16,128}$/.test(doc.approval.approvalId || "") ||
      !—XA-z0{}%/^[A-Za-z0-9_-]{16,128}$/.test(doc.approval.approvedAt)) {
    return reject("LIVE_APPROVAL_RISK_LIMITS_INVALID");
  }
  const policy = Object.freeze({
    ...p,
    allowedInstruments: Object.freeze([...p.allowedInstruments]),
    allowedMarginModes: Object.freeze([...p.allowedMarginModes]),
    allowedSides: Object.freeze([...p.allowedSides]),
    allowedOrderTypes: Object.freeze([...p.allowedOrderTypes])
  });
  return Object.freeze({
    valid: true,
    status: "APPROVED_FOR_LIVE_EXECUTION",
    enabled: true,
    executable: true,
    approval: Object.freeze({
      approvedBy: doc.approval.approvedBy,
      approvalId: doc.approval.approvalId,
      approvedAt: doc.approval.approvedAt
    }),
    policy
  });
}

/** Both independent runtime switches must be the exact string "true". */
export function areOkxLiveOrderWriteFlagsEnabled(env) {
  return env?.OKX_LIVE_EXECUTION_ENABLED === "true" &&
    env?.OKX_LIVE_ORDER_WRITES_ENABLED === "true";
}
