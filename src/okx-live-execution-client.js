const API_BASE = "https://openapi.okx.com";
const ORDER_PATH = "/api/v5/trade/order";
const MAX_RESPONSE_BYTES = 32768;
function fail(code) { throw new Error(code); }
const text = value => typeof value === "string" && value.trim().length > 0;

async function readJson(response) {
  if (!response || response.status !== 200 || response.ok !== true) fail("OKX_LIVE_ORDER_HTTP_UNRESOLVED");
  const contentType = response.headers?.get?.("content-type") ?? "";
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) fail("OKX_LIVE_ORDER_CONTENT_TYPE_INVALID");
  const length = response.headers?.get?.("content-length");
  if (length !== null && length !== undefined) {
    const n = Number(length);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_RESPONSE_BYTES) fail("OKX_LIVE_ORDER_RESPONSE_TOO_LARGE");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_LIVE_ORDER_RESPONSE_TOO_LARGE");
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { fail("OKX_LIVE_ORDER_RESPONSE_INVALID"); }
}

/**
 * The only network write client in the Preview execution path.
 * Exactly one POST is possible per durable SUBMITTING claim; every ambiguous
 * outcome is UNKNOWN and must be resolved by read-only clOrdId reconciliation.
 */
export function createOkxLiveExecutionClient({
  mode, writeEnabled, signer, signerAuthority, ledger, getReconciledState, getLeverageInfo, getMarketSnapshot,
  policy, maxSnapshotAgeMs = 5000, fetchImpl = globalThis.fetch, timeoutMs = 8000,
  clock = () => Date.now()
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (writeEnabled !== true) fail("LIVE_ORDER_WRITES_DISABLED");
  if (!signer || signer.mode !== "live" || signer.writeEnabled !== true ||
      typeof signer.signOrder !== "function" ||
      !signerAuthority || typeof signerAuthority !== "object" ||
      !ledger || !["getIntent","claimSubmission","recordSubmissionOutcome"].every(k => typeof ledger[k] === "function") ||
      typeof getReconciledState !== "function" || typeof getLeverageInfo !== "function" ||
      typeof getMarketSnapshot !== "function" || !policy ||
      typeof fetchImpl !== "function" || typeof clock !== "function" ||
      !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 1 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail("INVALID_OKX_LIVE_EXECUTION_CLIENT");
  }

  async function submitApprovedIntent({ intentId, fingerprint } = {}) {
    if (!text(intentId) || typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint)) {
      fail("INVALID_SUBMISSION_REQUEST");
    }
    const intent = await ledger.getIntent(intentId);
    if (!intent || intent.state !== "APPROVED" || intent.fingerprint !== fingerprint) {
      fail("APPROVED_INTENT_REQUIRED");
    }
    const proposal = intent.proposal;
    if (!proposal || proposal.mode !== "live" || proposal.product !== "SWAP" ||
        proposal.accountScopeId === undefined || !text(proposal.orderBodyJson) ||
        !text(proposal.clientOrderId)) fail("APPROVED_LIVE_PROPOSAL_INVALID");

    // Fresh read-only account state is gathered before the atomic ledger claim.
    const [state,leverageResult] = await Promise.all([
      getReconciledState(),getLeverageInfo(proposal.instrumentId)
    ]);
    if (!state || state.mode !== "live" || state.readOnly !== true ||
        state.source !== "OKX_LIVE_RECONCILIATION" || state.reconciled !== true ||
        !Number.isSafeInteger(state.accountSnapshotTimestamp) ||
        !Array.isArray(state.openPositions) || !Array.isArray(state.openOrders) || !Number.isFinite(state.equityUsdt)) fail("FRESH_LIVE_RISK_STATE_REQUIRED");
    if (!leverageResult || leverageResult.mode !== "live" || leverageResult.readOnly !== true ||
        leverageResult.source !== "OKX_LIVE_PRIVATE_READ" || !Array.isArray(leverageResult.data) ||
        !Number.isFinite(proposal.leverage) || proposal.leverage <= 0) fail("TRUSTED_ISOLATED_LEVERAGE_REQUIRED");
    const expectedPosSide = proposal.positionMode === "net_mode" ? "net" :
      proposal.positionMode === "long_short_mode" ? proposal.direction : null;
    const leverageRows = leverageResult.data.filter(row=>row&&row.instId===proposal.instrumentId&&
      row.mgnMode==="isolated"&&row.posSide===expectedPosSide);
    if (leverageRows.length!==1 || typeof leverageRows[0].lever!=="string" ||
        !/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(leverageRows[0].lever) ||
        Number(leverageRows[0].lever)!==proposal.leverage) fail("APPROVED_LEVERAGE_MISMATCH");
    // Read the quote only after account and leverage checks finish. This makes
    // the market observation the final external read before the durable claim.
    const marketSnapshot = await getMarketSnapshot(proposal.instrumentId);
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_EXECUTION_CLOCK");
    if (!Number.isSafeInteger(proposal.marketDataTimestamp) ||
        !Number.isSafeInteger(policy.maxMarketDataAgeMs) || policy.maxMarketDataAgeMs < 1 ||
        proposal.marketDataTimestamp > now || now - proposal.marketDataTimestamp > policy.maxMarketDataAgeMs) {
      fail("APPROVED_MARKET_DATA_STALE");
    }
    // A proposal's original quote is not sufficient at submission time. Fetch
    // a fresh public quote for the exact instrument before reserving the order.
    if (!marketSnapshot || marketSnapshot.source !== "OKX_PUBLIC_REST" ||
        marketSnapshot.authenticated !== false || marketSnapshot.instrumentId !== proposal.instrumentId) {
      fail("APPROVED_MARKET_SNAPSHOT_UNTRUSTED");
    }
    if (![marketSnapshot.bidPrice,marketSnapshot.askPrice,marketSnapshot.markPrice].every(value =>
        typeof value === "number" && Number.isFinite(value) && value > 0) ||
        marketSnapshot.bidPrice > marketSnapshot.askPrice) {
      fail("APPROVED_MARKET_QUOTE_INVALID");
    }
    if (!Number.isSafeInteger(marketSnapshot.marketDataTimestamp) ||
        marketSnapshot.marketDataTimestamp > now ||
        now - marketSnapshot.marketDataTimestamp > Math.min(policy.maxMarketDataAgeMs,maxSnapshotAgeMs)) {
      fail("APPROVED_MARKET_SNAPSHOT_STALE");
    }
    if (marketSnapshot.marketDataTimestamp < proposal.marketDataTimestamp) {
      fail("APPROVED_MARKET_SNAPSHOT_REGRESSED");
    }
    const stopLossPrice=Number(proposal.slTriggerPx),takeProfitPrice=Number(proposal.tpTriggerPx);
    const markPrice=marketSnapshot.markPrice;
    if (!Number.isFinite(stopLossPrice) || stopLossPrice <= 0 ||
        !Number.isFinite(takeProfitPrice) || takeProfitPrice <= 0 ||
        (proposal.direction === "long" && !(markPrice > stopLossPrice && markPrice < takeProfitPrice)) ||
        (proposal.direction === "short" && !(markPrice < stopLossPrice && markPrice > takeProfitPrice)) ||
        !["long","short"].includes(proposal.direction)) {
      fail("APPROVED_MARKET_PROTECTIVE_LEVEL_CROSSED");
    }
    // Match the exact snapshot-age limit persisted with the approved proposal.
    const submissionPolicy = Object.freeze({ ...policy, maxSnapshotAgeMs });
    const claim = await ledger.claimSubmission({
      intentId, fingerprint,
      reconciledState:{observedAt:state.accountSnapshotTimestamp,equityUsdt:state.equityUsdt,openPositions:state.openPositions,openOrders:state.openOrders,dailyRealizedLossUsdt:state.dailyRealizedLossUsdt,weeklyRealizedLossUsdt:state.weeklyRealizedLossUsdt,strategyDrawdownUsdt:state.strategyDrawdownUsdt},
      policy:submissionPolicy, now
    });
    if (!claim?.claimed || claim.state !== "SUBMITTING" || claim.clOrdId !== proposal.clientOrderId) {
      return Object.freeze({submitted:false,status:claim?.reason || "SUBMISSION_CLAIM_REJECTED"});
    }

    let signed;
    try {
      signed = await signer.signOrder({
        method:"POST",path:ORDER_PATH,body:proposal.orderBodyJson,
        proposal:{
          instrumentId:proposal.instrumentId,direction:proposal.direction,
          contracts:proposal.sz,entryPrice:proposal.px,markPrice:proposal.markPrice,
          stopLossPrice:proposal.slTriggerPx,takeProfitPrice:proposal.tpTriggerPx,
          clientOrderId:proposal.clientOrderId,attachAlgoClientOrderId:proposal.algoClientOrderId,
          marginMode:proposal.marginMode,orderType:proposal.orderType,stpMode:proposal.stpMode
        },
        authority:signerAuthority
      });
      if (!signed || signed.mode !== "live" || signed.writeEnabled !== true ||
          signed.method !== "POST" || signed.path !== ORDER_PATH ||
          signed.body !== proposal.orderBodyJson ||
          signed.headers?.["x-simulated-trading"] !== undefined ||
          signed.headers?.["content-type"] !== "application/json" ||
          !text(signed.headers?.["OK-ACCESS-KEY"]) ||
          !text(signed.headers?.["OK-ACCESS-SIGN"]) ||
          !text(signed.headers?.["OK-ACCESS-TIMESTAMP"]) ||
          !text(signed.headers?.["OK-ACCESS-PASSPHRASE"])) {
        fail("SIGNED_LIVE_REQUEST_INVARIANT_FAILED");
      }
    } catch {
      // The durable claim already exists. Keep its reservation and resolve it
      // through the same read-only clOrdId path rather than inventing a
      // terminal rejection state that the exchange has not independently proved.
      await ledger.recordSubmissionOutcome({intentId,outcome:"UNKNOWN",now:clock()});
      return Object.freeze({submitted:false,status:"LOCAL_SIGNING_FAILED_REQUIRES_READ_ONLY_RECONCILIATION",intentId});
    }

    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("OKX_LIVE_ORDER_TIMEOUT"));
        }, timeoutMs);
      });
      const operation = (async () => {
        const response = await fetchImpl(API_BASE + ORDER_PATH, {
          method:"POST",headers:signed.headers,body:signed.body,
          // Cloudflare Workers supports manual redirects; never follow a write redirect.
          redirect:"manual",signal:controller.signal
        });
        if ([301,302,303,307,308].includes(response?.status)) {
          fail("OKX_LIVE_ORDER_REDIRECT_REJECTED");
        }
        return await readJson(response);
      })();
      const body = await Promise.race([operation, timeout]);
      if (!body || typeof body.code !== "string" || !Array.isArray(body.data) || body.data.length !== 1) {
        fail("OKX_LIVE_ORDER_RESPONSE_INVALID");
      }
      const result = body.data[0];
      if (body.code === "0" && result?.sCode === "0" &&
          result.clOrdId === proposal.clientOrderId && text(result.ordId)) {
        await ledger.recordSubmissionOutcome({
          intentId,outcome:"ACKNOWLEDGED",exchangeOrderId:result.ordId,now:clock()
        });
        return Object.freeze({submitted:true,status:"ACKNOWLEDGED",intentId,exchangeOrderId:result.ordId});
      }
      if (body.code !== "0" || (typeof result?.sCode === "string" && result.sCode !== "0")) {
        // Even an exchange error is reconciled by clOrdId before reservation
        // release; this keeps all post-start outcomes on the same safe path.
        await ledger.recordSubmissionOutcome({intentId,outcome:"UNKNOWN",now:clock()});
        return Object.freeze({submitted:false,status:"EXCHANGE_REJECTION_REQUIRES_READ_ONLY_RECONCILIATION",intentId});
      }
      fail("OKX_LIVE_ORDER_RESPONSE_AMBIGUOUS");
    } catch {
      // Once fetch has started, any timeout, disconnect, malformed response, or
      // body-read failure is ambiguous. Never send a second POST automatically.
      await ledger.recordSubmissionOutcome({
        intentId,outcome:"UNKNOWN",now:clock()
      });
      return Object.freeze({
        submitted:false,status:"UNKNOWN_REQUIRES_READ_ONLY_RECONCILIATION",
        intentId
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({mode:"live",writeEnabled:true,submitApprovedIntent});
}
