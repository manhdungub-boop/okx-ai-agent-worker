const ALGO_TYPES = ["conditional", "oco", "chase", "trigger", "move_order_stop", "iceberg", "twap", "smart_iceberg"];
function fail(code) { throw new Error(code); }
function trusted(result) {
  return result?.mode === "demo" && result.readOnly === true &&
    result.source === "OKX_DEMO_PRIVATE_REST" && Array.isArray(result.data);
}

/**
 * Reads every supported class of pending standard and algo order for one
 * instrument. Only this intent's parent, verified child orders, and attached
 * algo client ID may remain pending. Any unknown order freezes reconciliation.
 */
export async function collectOkxDemoPendingOrderEvidence({
  accountClient, proposal, parentOrder, childEvidence
} = {}) {
  if (!accountClient || typeof accountClient.getPendingOrders !== "function" ||
      typeof accountClient.getPendingAlgoOrders !== "function") {
    fail("PENDING_ORDER_READS_UNAVAILABLE");
  }
  if (!proposal || proposal.mode !== "demo" ||
      !["BTC-USDT-SWAP", "ETH-USDT-SWAP"].includes(proposal.instrumentId) ||
      !parentOrder || parentOrder.instId !== proposal.instrumentId ||
      typeof parentOrder.ordId !== "string" || !/^\d{1,24}$/.test(parentOrder.ordId) ||
      !childEvidence?.verified || !Array.isArray(childEvidence.childOrders) ||
      typeof proposal.algoClientOrderId !== "string" || !proposal.algoClientOrderId) {
    fail("PENDING_ORDER_SCOPE_INVALID");
  }
  const allowedOrderIds = new Set([parentOrder.ordId]);
  for (const child of childEvidence.childOrders) {
    if (!child || typeof child.ordId !== "string" || !/^\d{1,24}$/.test(child.ordId) ||
        allowedOrderIds.has(child.ordId)) fail("PENDING_ORDER_CHILD_SCOPE_INVALID");
    allowedOrderIds.add(child.ordId);
  }
  const standard = await accountClient.getPendingOrders(proposal.instrumentId);
  if (!trusted(standard)) fail("PENDING_STANDARD_ORDER_SNAPSHOT_UNTRUSTED");
  const pendingStandardIds = new Set();
  for (const order of standard.data) {
    if (!order || order.instId !== proposal.instrumentId ||
        typeof order.ordId !== "string" || pendingStandardIds.has(order.ordId)) {
      fail("PENDING_STANDARD_ORDER_SNAPSHOT_INVALID");
    }
    pendingStandardIds.add(order.ordId);
    if (!allowedOrderIds.has(order.ordId)) fail("CONFLICTING_PENDING_STANDARD_ORDER");
  }
  const pendingAlgoIds = new Set();
  let algoCount = 0;
  for (const ordType of ALGO_TYPES) {
    const result = await accountClient.getPendingAlgoOrders({instId:proposal.instrumentId,ordType});
    if (!trusted(result)) fail("PENDING_ALGO_ORDER_SNAPSHOT_UNTRUSTED");
    for (const algo of result.data) {
      if (!algo || algo.instId !== proposal.instrumentId || algo.ordType !== ordType ||
          typeof algo.algoId !== "string" || pendingAlgoIds.has(algo.algoId)) {
        fail("PENDING_ALGO_ORDER_SNAPSHOT_INVALID");
      }
      pendingAlgoIds.add(algo.algoId);
      algoCount += 1;
      if (algo.algoClOrdId !== proposal.algoClientOrderId) {
        fail("CONFLICTING_PENDING_ALGO_ORDER");
      }
    }
  }
  return Object.freeze({
    verified:true, readOnly:true, instrumentId:proposal.instrumentId,
    standardPendingCount:pendingStandardIds.size, algoPendingCount:algoCount,
    allowedOrderCount:allowedOrderIds.size, positionReconciled:false
  });
}
