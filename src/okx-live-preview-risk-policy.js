const EXPECTED = Object.freeze({
  scope: "okx-live-execution-preview-v1",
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
const sameArray = (a,b) => Array.isArray(a) && a.length === b.length &&
  b.every((value,index) => Object.hasOwn(a,index) && a[index] === value);

/** Parse and validate the exact operator-approved policy for isolated Preview validation only. */
export function loadOkxLivePreviewRiskPolicy(raw) {
  let doc;
  try { doc = typeof raw === "string" ? JSON.parse(raw) : raw; }
  catch { return Object.freeze({ valid:false, code:"RISK_POLICY_JSON_INVALID" }); }
  if (!doc || typeof doc !== "object" || Array.isArray(doc) ||
      doc.status !== "APPROVED_FOR_PREVIEW_VALIDATION" || doc.enabled !== false ||
      doc.approved !== true || doc.approvalRequired !== false || doc.notForExecution !== true ||
      doc.scope !== EXPECTED.scope || doc.accountingCurrency !== EXPECTED.accountingCurrency ||
      doc.calendar?.timezone !== EXPECTED.timezone ||
      doc.approval?.approvedBy !== "operator_chat_confirmation" ||
      typeof doc.approval?.approvedAt !== "string" ||
      !Number.isFinite(Date.parse(doc.approval.approvedAt))) {
    return Object.freeze({ valid:false, code:"RISK_POLICY_APPROVAL_OR_SCOPE_INVALID" });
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
      p.roundTripFeeReserveRate !== EXPECTED.roundTripFeeReserveRate ||
      p.fundingReserveRate !== EXPECTED.fundingReserveRate ||
      !sameArray(p.allowedSides, EXPECTED.allowedSides) ||
      !sameArray(p.allowedOrderTypes, EXPECTED.allowedOrderTypes)) {
    return Object.freeze({ valid:false, code:"RISK_POLICY_LIMITS_INVALID" });
  }
  const policy = Object.freeze({ ...p, allowedInstruments:Object.freeze([...p.allowedInstruments]),
    allowedSides:Object.freeze([...p.allowedSides]), allowedOrderTypes:Object.freeze([...p.allowedOrderTypes]),
    allowedMarginModes:Object.freeze([...p.allowedMarginModes]) });
  return Object.freeze({
    valid:true, status:"APPROVED_FOR_PREVIEW_VALIDATION", enabled:false, executable:false,
    approvalRecorded:true, policy,
    summary:Object.freeze({ maxLossPerTradeUsdt:p.maxLossPerTradeUsdt, dailyLossLimitUsdt:p.dailyLossLimitUsdt,
      weeklyLossLimitUsdt:p.weeklyLossLimitUsdt, maxConcurrentPositions:p.maxConcurrentPositions,
      allowedInstruments:[...p.allowedInstruments], maxLeverage:p.maxLeverage, allowedMarginModes:[...p.allowedMarginModes],
      maxPositionNotionalUsdt:p.maxPositionNotionalUsdt, maxAggregateExposureUsdt:p.maxAggregateExposureUsdt })
  });
}
