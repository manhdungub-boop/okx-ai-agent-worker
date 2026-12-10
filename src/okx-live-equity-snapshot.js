const SOURCE = "OKX_LIVE_PRIVATE_READ";
function fail(code) { throw new Error(code); }

/**
 * Appends a timestamped USDT equity snapshot from OKX's atomic account/
 * position-risk response. It never substitutes USD totalEq for USDT eq.
 */
export async function syncOkxLiveEquitySnapshot({
  mode, accountClient, ledger, clock = () => Date.now(), maxExchangeSnapshotAgeMs = 30000
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (!accountClient || typeof accountClient.getAccountPositionRisk !== "function" ||
      !ledger || typeof ledger.appendEquitySnapshot !== "function") {
    fail("EQUITY_SNAPSHOT_DEPENDENCIES_REQUIRED");
  }
  if (typeof clock !== "function" || !Number.isSafeInteger(maxExchangeSnapshotAgeMs) || maxExchangeSnapshotAgeMs < 1) {
    fail("INVALID_EQUITY_SNAPSHOT_CONFIGURATION");
  }
  const requestedAt = clock();
  if (!Number.isSafeInteger(requestedAt) || requestedAt <= 0) fail("INVALID_EQUITY_SNAPSHOT_CLOCK");

  const response = await accountClient.getAccountPositionRisk();
  const observedAt = clock();
  if (!Number.isSafeInteger(observedAt) || observedAt < requestedAt) fail("INVALID_EQUITY_SNAPSHOT_CLOCK");
  if (!response || response.source !== SOURCE || response.mode !== "live" ||
      response.readOnly !== true || !Array.isArray(response.data) ||
      response.data.length !== 1) fail("UNTRUSTED_EQUITY_SNAPSHOT");
  const snapshot = response.data[0];
  if (!snapshot || typeof snapshot.ts !== "string" || !/^\d{13}$/.test(snapshot.ts) ||
      !Array.isArray(snapshot.balData) || !Array.isArray(snapshot.posData)) {
    fail("OKX_LIVE_ACCOUNT_POSITION_RISK_INVALID");
  }
  const accountSnapshotTimestamp = Number(snapshot.ts);
  if (!Number.isSafeInteger(accountSnapshotTimestamp) || accountSnapshotTimestamp <= 0 ||
      accountSnapshotTimestamp > observedAt) fail("EQUITY_SNAPSHOT_TIMESTAMP_INVALID");
  if (observedAt - accountSnapshotTimestamp > maxExchangeSnapshotAgeMs) fail("EQUITY_SNAPSHOT_EXCHANGE_DATA_STALE");
  const rows = snapshot.balData.filter(row => row && row.ccy === "USDT");
  if (rows.length !== 1 || typeof rows[0].eq !== "string" || !rows[0].eq.trim()) {
    fail("USDT_EQUITY_MISSING_OR_AMBIGUOUS");
  }
  const equityUsdt = Number(rows[0].eq);
  if (!Number.isFinite(equityUsdt) || equityUsdt <= 0) fail("USDT_EQUITY_INVALID");

  const baselineSourceRef=String(accountSnapshotTimestamp);
  const observationSourceRef=String(accountSnapshotTimestamp)+":"+String(observedAt);
  const baselineMethods=typeof ledger.getInitialEquityBaseline==="function"&&
    typeof ledger.recordInitialEquityBaseline==="function";
  if((typeof ledger.getInitialEquityBaseline==="function")!==(typeof ledger.recordInitialEquityBaseline==="function")) {
    fail("EQUITY_BASELINE_LEDGER_INCOMPLETE");
  }
  if(baselineMethods&&!await ledger.getInitialEquityBaseline()) {
    await ledger.recordInitialEquityBaseline({
      baselineId:`okx_live_equity_baseline:${accountSnapshotTimestamp}`,
      occurredAt:accountSnapshotTimestamp,equityUsdt,
      source:"OKX_LIVE_PRIVATE_READ",sourceRef:baselineSourceRef
    });
  }
  return ledger.appendEquitySnapshot({
    eventId: "okx_live_equity:"+observationSourceRef,
    occurredAt: observedAt,
    equityUsdt,
    source: "okx_live_account_position_risk",
    sourceRef:observationSourceRef,
    details: Object.freeze({
      currency: "USDT",
      accountSnapshotTimestamp,
      observedAt,
      accountingField: "balData.USDT.eq",
      totalEqIgnored: true
    })
  });
}
