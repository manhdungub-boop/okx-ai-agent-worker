import test from "node:test";
import assert from "node:assert/strict";
import {
  loadOkxLiveExecutionApprovalPolicy,
  areOkxLiveOrderWriteFlagsEnabled
} from "../src/okx-live-execution-approval-policy.js";

const now = 1800000000000;
const approver = "trusted-reviewer-subject";
const fixture = () => ({
  status: "APPROVED_FOR_LIVE_EXECUTION",
  enabled: true,
  approved: true,
  notForExecution: false,
  scope: "okx-live-execution-live-v1",
  accountingCurrency: "USDT",
  calendar: { timezone: "Asia/Ho_Chi_Minh" },
  approval: {
    approvedBy: approver,
    approvalId: "live-approval-20261212-0001",
    approvedAt: new Date(now - 60000).toISOString()
  },
  policy: {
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
  }
});
const load = doc => loadOkxLiveExecutionApprovalPolicy(doc, {
  approverSubjects: [approver], now
});

test("accepts only a fresh, allowlisted Live approval with fixed risk limits", () => {
  const result = load(fixture());
  assert.equal(result.valid, true);
  assert.equal(result.executable, true);
  assert.equal(result.policy.maxLeverage, 2);
  assert.equal(Object.isFrozen(result.policy), true);
  assert.equal(Object.isFrozen(result.policy.allowedInstruments), true);
});

test("rejects Preview policy documents and missing approval context", () => {
  const preview = fixture();
  preview.status = "APPROVED_FOR_PREVIEW_VALIDATION";
  preview.enabled = false;
  assert.equal(load(preview).valid, false);
  assert.equal(loadOkxLiveExecutionApprovalPolicy(fixture(), { now }).code,
    "LIVE_APPROVAL_VALIDATION_CONTEXT_INVALID");
});

test("rejects an unapproved subject, malformed approval ID, and stale approval", () => {
  const wrongSubject = fixture();
  wrongSubject.approval.approvedBy = "not-allowlisted";
  assert.equal(load(wrongSubject).valid, false);
  const wrongId = fixture();
  wrongId.approval.approvalId = "short";
  assert.equal(load(wrongId).valid, false);
  const stale = fixture();
  stale.approval.approvedAt = new Date(now - 25 * 60 * 60 * 1000).toISOString();
  assert.equal(load(stale).code, "LIVE_APPROVAL_EXPIRED_OR_INVALID");
});

test("rejects future approvals, wrong scope, and execution-denial flags", () => {
  const future = fixture();
  future.approval.approvedAt = new Date(now + 1).toISOString();
  assert.equal(load(future).valid, false);
  const wrongScope = fixture();
  wrongScope.scope = "okx-live-execution-preview-v1";
  assert.equal(load(wrongScope).valid, false);
  const denied = fixture();
  denied.notForExecution = true;
  assert.equal(load(denied).valid, false);
});

test("rejects any changed risk limit or instrument allowlist", () => {
  for (const patch of [
    { maxLossPerTradeUsdt: 0.5 },
    { dailyLossLimitUsdt: 2 },
    { maxLeverage: 3 },
    { maxPositionNotionalUsdt: 26 },
    { allowedInstruments: ["BTC-USDT-SWAP", "DOGE-USDT-SWAP"] },
    { allowedMarginModes: ["cross"] },
    { allowedOrderTypes: ["market"] }
  ]) {
    const doc = fixture();
    doc.policy = { ...doc.policy, ...patch };
    assert.equal(load(doc).valid, false, JSON.stringify(patch));
  }
});

test("requires both independent write flags and exact string values", () => {
  assert.equal(areOkxLiveOrderWriteFlagsEnabled({}), false);
  assert.equal(areOkxLiveOrderWriteFlagsEnabled({
    OKX_LIVE_EXECUTION_ENABLED: "true"
  }), false);
  assert.equal(areOkxLiveOrderWriteFlagsEnabled({
    OKX_LIVE_ORDER_WRITES_ENABLED "true"
  }), false);
  assert.equal(areOkxLiveOrderWriteFlagsEnabled({
    OKX_LIVE_EXECUTION_ENABLED: true,
    OKX_LIVE_ORDER_WRITES_ENABLED: "true"
  }), false);
  assert.equal(areOkxLiveOrderWriteFlagsEnabled({
    OKX_LIVE_EXECUTION_ENABLED: "true",
    OKX_LIVE_ORDER_WRITES_ENABLED: "true"
  }), true);
});

test("rejects sparse holes in every approval allowlist", () => {
  for (const patch of [
    { allowedInstruments: Array(2) },
    { allowedMarginModes: Array(1) },
    { allowedSides: Array(2) },
    { allowedOrderTypes: Array(1) }
  ]) {
    const doc = fixture();
    doc.policy = { ...doc.policy, ...patch };
    assert.equal(load(doc).code, "LIVE_APPROVAL_RISK_LIMITS_INVALID", JSON.stringify(Object.keys(patch)[0]));
  }
});
