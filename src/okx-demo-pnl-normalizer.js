const ALLOWED_INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
const SOURCE = "OKX_DEMO_PRIVATE_REST";

function fail(code) { throw new Error(code); }
function finiteDecimal(value, code) {
  if (typeof value !== "string" || !value.trim()) fail(code);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) fail(code);
  return parsed;
}
function timestamp(value, code) {
  if (typeof value !== "string" || !/^\d{13}$/.test(value)) fail(code);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) fail(code);
  return parsed;
}
function envelope(value, code) {
  if (!value || value.source !== SOURCE || value.mode !== "demo" ||
      value.readOnly !== true || !Array.isArray(value.data)) fail(code);
  return value.data;
}

/**
 * Converts one OKX SWAP fill into a net cash-impact ledger event.
 * fillPnl is zero for opening fills; fee is independently charged/rebated.
 */
export function normalizeOkxDemoFill(row) {
  if (!row || row.instType !== "SWAP" || !ALLOWED_INSTRUMENTS.has(row.instId) ||
      typeof row.billId !== "string" || !/^\d+$/.test(row.billId) ||
      typeof row.tradeId !== "string" || !row.tradeId ||
      row.feeCcy !== "USDT" || !["long", "short", "net"].includes(row.posSide) ||
      typeof row.subType !== "string" || !/^\d+$/.test(row.subType)) {
    fail("OKX_DEMO_FILL_NOT_NORMALIZABLE");
  }
  const fillPnlUsdt = finiteDecimal(row.fillPnl, "OKX_DEMO_FILL_PNL_INVALID");
  const feeUsdt = finiteDecimal(row.fee, "OKX_DEMO_FILL_FEE_INVALID");
  const netPnlUsdt = fillPnlUsdt + feeUsdt;
  if (!Number.isFinite(netPnlUsdt)) fail("OKX_DEMO_FILL_NET_PNL_INVALID");
  const source = "okx_demo_fills";
  const sourceRef = `${row.instId}:${row.billId}`;
  return Object.freeze({
    eventId: `${source}:${sourceRef}`,
    occurredAt: timestamp(row.fillTime, "OKX_DEMO_FILL_TIME_INVALID"),
    pnlUsdt: netPnlUsdt,
    source,
    sourceRef,
    details: Object.freeze({
      instrumentId: row.instId,
      tradeId: row.tradeId,
      fillPnlUsdt,
      feeUsdt,
      feeCurrency: row.feeCcy,
      positionSide: row.posSide,
      subtype: row.subType,
      accounting: "fillPnl_plus_fee"
    })
  });
}

/**
 * Uses the signed balance delta exactly once for a funding bill.
 * The separate pnl field is retained for audit, never added a second time.
 */
export function normalizeOkxDemoFundingBill(row) {
  if (!row || row.instType !== "SWAP" || !ALLOWED_INSTRUMENTS.has(row.instId) ||
      row.ccy !== "USDT" || row.mgnMode !== "isolated" || row.type !== "8" ||
      !["173", "174"].includes(row.subType) ||
      typeof row.billId !== "string" || !/^\d+$/.test(row.billId)) {
    fail("OKX_DEMO_FUNDING_NOT_NORMALIZABLE");
  }
  const balanceChangeUsdt = finiteDecimal(row.balChg, "OKX_DEMO_FUNDING_BALANCE_CHANGE_INVALID");
  const reportedPnlUsdt = finiteDecimal(row.pnl, "OKX_DEMO_FUNDING_PNL_INVALID");
  if ((row.subType === "173" && balanceChangeUsdt > 0) ||
      (row.subType === "174" && balanceChangeUsdt < 0)) {
    fail("OKX_DEMO_FUNDING_SIGN_MISMATCH");
  }
  const source = "okx_demo_funding";
  const sourceRef = `${row.instId}:${row.billId}`;
  return Object.freeze({
    eventId: `${source}:${sourceRef}`,
    occurredAt: timestamp(row.ts, "OKX_DEMO_FUNDING_TIME_INVALID"),
    pnlUsdt: balanceChangeUsdt,
    source,
    sourceRef,
    details: Object.freeze({
      instrumentId: row.instId,
      billId: row.billId,
      subtype: row.subType,
      currency: row.ccy,
      marginMode: row.mgnMode,
      balanceChangeUsdt,
      reportedPnlUsdt,
      accounting: "signed_balChg_only"
    })
  });
}

/**
 * Prevalidates a complete supplied page before writing any rows.
 * Writes are idempotent across retries; a mid-write storage failure can be
 * retried safely because the ledger enforces event/source-reference uniqueness.
 * This function does not fetch pages, advance cursors, or assert completeness.
 */
export function ingestOkxDemoPnlPage({ fills, fundingBills, ledger } = {}) {
  if (!ledger || typeof ledger.appendRealizedPnl !== "function") fail("STRATEGY_LEDGER_REQUIRED");
  const fillRows = envelope(fills, "OKX_DEMO_FILLS_ENVELOPE_INVALID");
  const fundingRows = envelope(fundingBills, "OKX_DEMO_FUNDING_ENVELOPE_INVALID");
  const events = [
    ...fillRows.map(normalizeOkxDemoFill),
    ...fundingRows.map(normalizeOkxDemoFundingBill)
  ];
  const refs = new Set();
  for (const event of events) {
    const key = `${event.source}\u0000${event.sourceRef}`;
    if (refs.has(key)) fail("OKX_DEMO_PNL_PAGE_DUPLICATE_SOURCE_REF");
    refs.add(key);
  }
  const results = events.map(event => ledger.appendRealizedPnl(event));
  return Object.freeze({
    received: events.length,
    appended: results.filter(result => result.appended).length,
    duplicates: results.filter(result => result.duplicate).length,
    source: "OKX_DEMO_PNL_PAGE_INGESTION",
    mode: "demo",
    readOnly: true
  });
}


/**
 * Normalizes one already-fetched Demo page and commits its ledger rows and
 * pagination checkpoint in the same SQLite transaction.
 */
export function commitOkxDemoPnlImportPage({
  streamKey, page, ledger, cursorBillId, complete, committedAt, baselineHighWaterBillId
} = {}) {
  if (typeof streamKey !== "string") fail("INVALID_IMPORT_STREAM_KEY");
  const match = streamKey.match(/^(okx_demo_(fills|funding)):(BTC|ETH)-USDT-SWAP$/);
  if (!match) fail("INVALID_IMPORT_STREAM_KEY");
  const rows = envelope(page, "OKX_DEMO_IMPORT_PAGE_ENVELOPE_INVALID");
  const events = rows.map(match[2] === "fills" ? normalizeOkxDemoFill : normalizeOkxDemoFundingBill);
  if (!ledger || typeof ledger.commitRealizedPnlImportPage !== "function") {
    fail("ATOMIC_IMPORT_LEDGER_REQUIRED");
  }
  return ledger.commitRealizedPnlImportPage({
    streamKey, events, cursorBillId, complete, committedAt, baselineHighWaterBillId
  });
}
