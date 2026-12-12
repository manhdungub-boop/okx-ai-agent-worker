import { collectOkxDemoHistoryPages } from "./okx-demo-history-paginator.js";

function fail(code) { throw new Error(code); }
function trusted(result) {
  return result?.mode === "demo" && result.readOnly === true &&
    result.source === "OKX_DEMO_PRIVATE_REST" && Array.isArray(result.data);
}
function validTimestamp(value) {
  return typeof value === "string" && /^\\d{13}$/.test(value) && Number(value) > 0;
}

/**
 * Collects the complete bounded fills-history stream for one allowlisted
 * instrument, then returns fills at/after the approved parent creation time.
 * A short/empty terminal page is required; reaching maxPages is not complete.
 * This is read-only and intentionally does not inspect or mutate orders.
 */
export async function collectOkxDemoInstrumentActivityEvidence({
  accountClient, proposal, parentOrder, observedAt,
  pageLimit = 100, maxPages = 10
} = {}) {
  if (!accountClient || typeof accountClient.getFillsHistory !== "function") {
    fail("INVALID_INSTRUMENT_ACTIVITY_ACCOUNT_CLIENT");
  }
  if (!proposal || proposal.mode !== "demo" || proposal.product !== "SWAP" ||
      !["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(proposal.instrumentId) ||
      !parentOrder || parentOrder.instId !== proposal.instrumentId ||
      typeof parentOrder.ordId !== "string" || !/^\\d{1,24}$/.test(parentOrder.ordId) ||
      !validTimestamp(parentOrder.cTime) || !Number.isSafeInteger(observedAt) ||
      observedAt <= 0 || Number(parentOrder.cTime) > observedAt) {
    fail("INVALID_INSTRUMENT_ACTIVITY_SCOPE");
  }
  const history = await collectOkxDemoHistoryPages({
    instId: proposal.instrumentId,
    limit: pageLimit,
    maxPages,
    fetchPage: async ({ after, limit }) => {
      // No ordId filter: every fill for the instrument must be visible.
      const result = await accountClient.getFillsHistory({
        instId: proposal.instrumentId, after, limit
      });
      if (!trusted(result)) fail("INSTRUMENT_ACTIVITY_HISTORY_UNTRUSTED");
      return result.data;
    }
  });
  if (!history.complete) fail("INSTRUMENT_ACTIVITY_HISTORY_PAGE_LIMIT_REACHED");
  const relevantFills = [];
  for (const fill of history.records) {
    if (!fill || !validTimestamp(fill.fillTime)) fail("INSTRUMENT_ACTIVITY_FILL_TIMESTAMP_INVALID");
    const time = Number(fill.fillTime);
    if (time > observedAt) fail("INSTRUMENT_ACTIVITY_FILL_AFTER_OBSERVATION");
    if (time >= Number(parentOrder.cTime)) relevantFills.push(fill);
  }
  return Object.freeze({
    mode: "demo", readOnly: true, verified: true,
    instrumentId: proposal.instrumentId,
    parentOrderId: parentOrder.ordId,
    historyComplete: true,
    historyPagesFetched: history.pagesFetched,
    historyRecordCount: history.records.length,
    relevantFillCount: relevantFills.length,
    fills: Object.freeze(relevantFills),
    oldestBillId: history.oldestBillId,
    newestBillId: history.newestBillId,
    positionReconciled: false
  });
}
