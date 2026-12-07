function fail(code) { throw new Error(code); }

/**
 * Captures USDT cashBal from OKX Demo account/balance into the append-only
 * local ledger. It is read-only at the exchange boundary and idempotent.
 */
export async function syncOkxDemoCashBalanceSnapshot({
  mode, accountClient, ledger, clock = () => Date.now()
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (!accountClient || typeof accountClient.getBalance !== "function" ||
      !ledger || typeof ledger.appendCashBalanceSnapshot !== "function") {
    fail("CASH_BALANCE_SNAPSHOT_DEPENDENCIES_REQUIRED");
  }
  if (typeof clock !== "function") {
    fail("INVALID_CASH_BALANCE_SNAPSHOT_CONFIGURATION");
  }
  const requestedAt = clock();
  if (!Number.isSafeInteger(requestedAt) || requestedAt <= 0) fail("INVALID_CASH_BALANCE_SNAPSHOT_CLOCK");

  const response = await accountClient.getBalance();
  const observedAt = clock();
  if (!Number.isSafeInteger(observedAt) || observedAt < requestedAt) fail("INVALID_CASH_BALANCE_SNAPSHOT_CLOCK");
  if (!response || response.source !== "OKX_DEMO_PRIVATE_REST" ||
      response.mode !== "demo" || response.readOnly !== true ||
      !Array.isArray(response.data) || response.data.length !== 1 ||
      !Array.isArray(response.data[0]?.details)) fail("UNTRUSTED_CASH_BALANCE_SNAPSHOT");

  const rows = response.data[0].details.filter(row => row && row.ccy === "USDT");
  if (rows.length !== 1) fail("USDT_CASH_BALANCE_MISSING_OR_AMBIGUOUS");
  const row = rows[0];
  if (typeof row.uTime !== "string" || !/^\d{13}$/.test(row.uTime)) {
    fail("USDT_CASH_BALANCE_TIMESTAMP_INVALID");
  }
  const accountSnapshotTimestamp = Number(row.uTime);
  if (!Number.isSafeInteger(accountSnapshotTimestamp) || accountSnapshotTimestamp <= 0 ||
      accountSnapshotTimestamp > observedAt) fail("CASH_BALANCE_SNAPSHOT_TIMESTAMP_INVALID");
  if (typeof row.cashBal !== "string" || !row.cashBal.trim()) fail("USDT_CASH_BALANCE_INVALID");
  const cashBalanceUsdt = Number(row.cashBal);
  if (!Number.isFinite(cashBalanceUsdt) || cashBalanceUsdt < 0) fail("USDT_CASH_BALANCE_INVALID");

  return ledger.appendCashBalanceSnapshot({
    snapshotId: `okx_demo_cash_balance:${observedAt}`,
    occurredAt: observedAt, cashBalanceUsdt,
    source: "OKX_DEMO_PRIVATE_REST",
    sourceRef: String(accountSnapshotTimestamp),
    details: Object.freeze({
      currency: "USDT", accountingField: "details.USDT.cashBal",
      accountSnapshotTimestamp, observedAt, equityNotSubstituted: true
    })
  });
}
