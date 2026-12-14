const HEADERS = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store, max-age=0",
  pragma: "no-cache",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  vary: "cookie"
});

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

function safeStreams(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).map(item => ({
    streamKey: typeof item?.streamKey === "string" && /^[a-z0-9:_-]{1,128}$/i.test(item.streamKey)
      ? item.streamKey : null,
    complete: item?.complete === true,
    pagesCommitted: Number.isSafeInteger(item?.pagesCommitted) && item.pagesCommitted >= 0
      ? item.pagesCommitted : 0,
    rowsCommitted: Number.isSafeInteger(item?.rowsCommitted) && item.rowsCommitted >= 0
      ? item.rowsCommitted : 0
  }));
}

/**
 * Authenticated, read-only Live execution ledger status for the isolated
 * Preview reviewer workflow. This handler has no exchange client, signer,
 * proposal mutation, approval mutation, or submission capability.
 */
export function createOkxLiveExecutionPreviewStatusHandler({
  authenticateRequest, ledgerStubFactory, internalRpcCapability
} = {}) {
  if (typeof authenticateRequest !== "function" || typeof ledgerStubFactory !== "function") {
    throw new Error("LIVE_PREVIEW_STATUS_HANDLER_CONFIGURATION_INVALID");
  }
  return async function handleLiveExecutionPreviewStatus(request) {
    if (request?.method !== "GET") return json(405, { error: "METHOD_NOT_ALLOWED" });
    let reviewer = null;
    try { reviewer = await authenticateRequest(request); } catch { reviewer = null; }
    if (!reviewer || !Array.isArray(reviewer.roles) || !reviewer.roles.includes("reviewer") ||
        typeof reviewer.subject !== "string" || !reviewer.subject.trim()) {
      return json(401, { error: "REVIEWER_AUTHENTICATION_REQUIRED" });
    }
    try {
      const ledger = ledgerStubFactory();
      if (!ledger || typeof ledger.getExecutionFreeze !== "function" ||
          typeof ledger.getExecutionInitialEquityBaseline !== "function" ||
          typeof ledger.getExecutionStrategyImportStreams !== "function") {
        return json(503, { error: "LIVE_PREVIEW_LEDGER_UNAVAILABLE" });
      }
      const [freeze, baseline, streams] = await Promise.all([
        ledger.getExecutionFreeze(internalRpcCapability),
        ledger.getExecutionInitialEquityBaseline(internalRpcCapability),
        ledger.getExecutionStrategyImportStreams(internalRpcCapability)
      ]);
      return json(200, {
        status: "OK",
        mode: "live",
        readOnly: true,
        writeEnabled: false,
        exchangeOrderWrites: false,
        orderExecution: false,
        orderRoutesEnabled: false,
        frozen: freeze?.frozen !== false,
        freezeReason: typeof freeze?.reason === "string" && /^[A-Z0-9_]{1,64}$/.test(freeze.reason) ? freeze.reason : null,
        equityBaselinePresent: Boolean(baseline),
        pnlImportStreams: safeStreams(streams)
      });
    } catch {
      return json(503, { error: "LIVE_PREVIEW_STATUS_UNAVAILABLE" });
    }
  };
}
