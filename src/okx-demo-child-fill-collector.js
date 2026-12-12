import { collectOkxDemoHistoryPages } from "./okx-demo-history-paginator.js";
import { validateDemoChildFillEvidence } from "./okx-demo-child-fill-evidence.js";

function fail(code) { throw new Error(code); }
function trusted(result) {
  return result?.mode === "demo" && result.readOnly === true &&
    result.source === "OKX_DEMO_PRIVATE_REST" && Array.isArray(result.data);
}

/**
 * Collect and validate all attached TP/SL child-order fills using fixed,
 * read-only Demo account-client methods. This function never places,
 * cancels, amends, or writes orders. It does not claim position reconciliation.
 */
export async function collectOkxDemoChildFillEvidence({
  accountClient, proposal, parentFilledSize, observedAt,
  pageLimit = 100, maxPagesPerChild = 10
} = {}) {
  if (!accountClient ||
      typeof accountClient.getAlgoOrderByClientId !== "function" ||
      typeof accountClient.getOrderById !== "function" ||
      typeof accountClient.getFillsHistory !== "function") {
    fail("INVALID_CHILD_FILL_ACCOUNT_CLIENT");
  }
  if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 100 ||
      !Number.isSafeInteger(maxPagesPerChild) || maxPagesPerChild < 1 || maxPagesPerChild > 100) {
    fail("INVALID_CHILD_FILL_COLLECTION_LIMIT");
  }

  const algoResult = await accountClient.getAlgoOrderByClientId(proposal?.algoClientOrderId);
  if (!trusted(algoResult) || algoResult.data.length !== 1) fail("CHILD_ALGO_LOOKUP_UNAVAILABLE");
  const algoHistory = algoResult.data[0];
  if (!algoHistory || algoHistory.instId !== proposal.instrumentId ||
      algoHistory.algoClOrdId !== proposal.algoClientOrderId ||
      !Array.isArray(algoHistory.ordIdList) || algoHistory.ordIdList.length < 1 ||
      algoHistory.ordIdList.length > 20) fail("CHILD_ALGO_ORDER_IDS_UNAVAILABLE");

  const childOrders = [];
  const fillsByOrderId = Object.create(null);
  const pagination = Object.create(null);

  for (const ordId of algoHistory.ordIdList) {
    const orderResult = await accountClient.getOrderById(proposal.instrumentId, ordId);
    if (!trusted(orderResult) || orderResult.data.length !== 1) fail("CHILD_ORDER_LOOKUP_UNAVAILABLE");
    childOrders.push(orderResult.data[0]);

    const history = await collectOkxDemoHistoryPages({
      instId: proposal.instrumentId,
      limit: pageLimit,
      maxPages: maxPagesPerChild,
      fetchPage: async ({ after, limit }) => {
        const result = await accountClient.getFillsHistory({
          instId: proposal.instrumentId, ordId, after, limit
        });
        if (!trusted(result)) fail("CHILD_FILL_HISTORY_UNTRUSTED");
        return result.data;
      }
    });
    if (!history.complete) fail("CHILD_FILL_HISTORY_PAGE_LIMIT_REACHED");
    fillsByOrderId[ordId] = history.records;
    pagination[ordId] = Object.freeze({
      pagesFetched: history.pagesFetched,
      complete: history.complete,
      recordCount: history.records.length,
      oldestBillId: history.oldestBillId,
      newestBillId: history.newestBillId
    });
  }

  const evidence = validateDemoChildFillEvidence({
    proposal, algoHistory, childOrders, fillsByOrderId, parentFilledSize, observedAt
  });
  return Object.freeze({
    ...evidence,
    pagination: Object.freeze(pagination),
    positionReconciled: false,
    note: "Child-fill evidence only; compare remainingContracts with a fresh independent position snapshot before reconciliation."
  });
}
