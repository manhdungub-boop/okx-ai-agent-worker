/**
 * Bounded cursor paginator for OKX endpoints whose records are newest-first
 * and whose `after` parameter returns records older than a billId.
 * No records are written and no durable cursor is claimed by this module.
 */
export async function collectOkxDemoHistoryPages({
  fetchPage, instId, after, limit = 100, maxPages = 10
} = {}) {
  if (typeof fetchPage !== "function") throw new Error("HISTORY_FETCH_PAGE_REQUIRED");
  if (!["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(instId)) throw new Error("INSTRUMENT_NOT_ALLOWED");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("INVALID_HISTORY_LIMIT");
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 100) throw new Error("INVALID_HISTORY_MAX_PAGES");
  if (after !== undefined && (typeof after !== "string" || !/^\d{1,24}$/.test(after))) {
    throw new Error("INVALID_HISTORY_CURSOR");
  }

  let cursor = after;
  let previousOldest;
  const seen = new Set();
  const records = [];
  let pagesFetched = 0;
  let complete = false;

  while (pagesFetched < maxPages) {
    const page = await fetchPage({ instId, after: cursor, limit });
    pagesFetched += 1;
    if (!Array.isArray(page) || page.length > limit) throw new Error("INVALID_HISTORY_PAGE");
    if (page.length === 0) {
      complete = true;
      break;
    }

    let pageOldest;
    let previousId;
    for (const row of page) {
      if (!row || row.instId !== instId || typeof row.billId !== "string" || !/^\d{1,24}$/.test(row.billId)) {
        throw new Error("INVALID_HISTORY_PAGE_RECORD");
      }
      const id = BigInt(row.billId);
      if (previousId !== undefined && id >= previousId) throw new Error("HISTORY_PAGE_NOT_NEWEST_FIRST");
      previousId = id;
      const key = row.billId;
      if (seen.has(key)) throw new Error("HISTORY_PAGINATION_DUPLICATE_BILL");
      if (previousOldest !== undefined && id >= BigInt(previousOldest)) throw new Error("HISTORY_CURSOR_DID_NOT_ADVANCE");
      seen.add(key);
      pageOldest = row.billId;
    }

    if (previousOldest !== undefined && BigInt(pageOldest) >= BigInt(previousOldest)) {
      throw new Error("HISTORY_CURSOR_DID_NOT_ADVANCE");
    }
    records.push(...page);
    previousOldest = pageOldest;
    cursor = pageOldest;

    if (page.length < limit) {
      complete = true;
      break;
    }
  }

  return Object.freeze({
    instId,
    records: Object.freeze(records),
    pagesFetched,
    complete,
    nextAfter: complete ? null : cursor,
    oldestBillId: previousOldest ?? null,
    newestBillId: records[0]?.billId ?? null
  });
}
