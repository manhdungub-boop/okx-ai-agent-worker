const EXPECTED = Object.freeze({
  scope: "okx-live-execution-preview-v1",
  maxLossPerTradeUsdt: 0.25,
  dailyLossLimitUsdt: 1,
  weeklyLossLimitUsdt: 2.5,
  maxConcurrentPositions: 1,
  allowedInstruments: ["BTC-USDT-SWAP", "ETH-USDT-SWAP"],
  allowedMarginModes: ["isolated"],
  maxLeverage: 2
});
const positive = n => typeof n === "number" && Number.isFinite(n) && n > 0;
const sameArray = (a,b) => Array.isArray(a) && a.length === b.length && a.every((v,i) => v === b[i]);

/** Parse and validate the operator-approved policy for isolated Preview validation only. */
export function loadOkxLivePreviewRiskPolicy(raw) {
  let doc;
  try { doc = typeof raw === "string" ? JSON.parse(raw) : raw; }
  catch { return Object.freeze({ valid:false, code:"RISK_POLICY_JSON_INVALID" }); }
  if (!doc || typeof doc !== "object" || Array.isArray(doc) ||
      doc.status !== "APPROVED_FOR_PREVIEW_VALIDATION" || doc.enabled !== false ||
      doc.approved !== true || doc.approvalRequired !== false || doc.notForExecution !== true ||
      doc.scope !== EXPECTED.scope || doc.accountingCurrency !== "USDT" ||
      doc.calendar?.timezone !== "Asia/Ho_Chi_Minh" ||
      doc.approval?.approvedBy !== "operator_chat_confirmation" ||
      typeof doc.approval?.approvedAt !== "string" ||
      !Number.isFinite(Date.parse(doc.approval.approvedAt))) {
    return Object.freeze({ valid:false, code:"RISK_POLICY_APPROVAL_OR_SCOPE_INVALID" });
  }
  const p = doc.policy;
  if (!p || typeof p !== "object" ||
      p.maxLossPerTradeUsdt !== EXPECTED.maxLossPerTradeUsdt ||
      p.dailyLossLimitUsdt !== EXPECTED.dailyLossLimitUsdt ||
      p.weeklyLossLimitUsdt !== EXPECTED.weeklyLossLimitUsdt ||
      p.maxConcurrentPositions !== EXPECTED.maxConcurrentPositions ||
      !sameArray(p.allowedInstruments, EXPECTED.allowedInstruments) ||
      !sameArray(p.allowedMarginModes, EXPECTED.allowedMarginModes) ||
      p.maxLeverage !== EXPECTED.maxLeverage ||
      !positive(p.capitalUsdt) || !positive(p.maxDrawdownUsdt) ||
      !positive(p.maxPositionNotionalUsdt) || !positive(p.maxAggregateExposureUsdt) ||
      !positive(p.minRewardRisk) || !Number.isFinite(p.maxMarketDataAgeMs) || p.maxMarketDataAgeMs < 1 ||
      !Number.isFinite(p.roundTripFeeReserveRate) || p.roundTripFeeReserveRate < 0 ||
      !Number.isFinite(p.fundingReserveRate) || p.fundingReserveRate < 0 ||
      !sameArray(p.allowedSides, ["long","short"]) || !sameArray(p.allowedOrderTypes, ["limit"])) {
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
