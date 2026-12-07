const API_BASE = "https://openapi.okx.com";
const CANCEL_PATH = "/api/v5/trade/cancel-order";
const MAX_RESPONSE_BYTES = 16384;
function fail(code) { throw new Error(code); }
const text = value => typeof value === "string" && value.trim().length > 0;

async function readJson(response) {
  if (!response || response.status !== 200 || response.ok !== true) fail("OKX_DEMO_CANCEL_HTTP_UNRESOLVED");
  const type = response.headers?.get?.("content-type") ?? "";
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(type)) fail("OKX_DEMO_CANCEL_CONTENT_TYPE_INVALID");
  const length = response.headers?.get?.("content-length");
  if (length !== null && length !== undefined) {
    const n = Number(length);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_RESPONSE_BYTES) fail("OKX_DEMO_CANCEL_RESPONSE_TOO_LARGE");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_DEMO_CANCEL_RESPONSE_TOO_LARGE");
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { fail("OKX_DEMO_CANCEL_RESPONSE_INVALID"); }
}

/**
 * Preview-only guarded cancellation path; never enable before the release gates pass.
 * One-shot Demo cancellation for an unfilled parent order only.
 * Partial fills and unexpected attached-algo observations fail closed for
 * manual review; no TP/SL cancellation endpoint is exposed here.
 */
export function createOkxDemoCancellationClient({
  mode, writeEnabled, signer, signerAuthority, ledger, accountClient,
  reconciler, fetchImpl = globalThis.fetch, clock = () => Date.now(),
  timeoutMs = 8000
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  if (writeEnabled !== true) fail("DEMO_ORDER_WRITES_DISABLED");
  if (!signer || signer.mode !== "demo" || signer.writeEnabled !== true ||
      typeof signer.signCancelOrder !== "function" ||
      !signerAuthority || typeof signerAuthority !== "object" ||
      !ledger || !["getIntent","claimCancellation","recordCancellationOutcome",
        "recordCancellationVerification","freezeScope","deferReconciliation"].every(k=>typeof ledger[k]==="function") ||
      !accountClient || accountClient.mode !== "demo" || accountClient.readOnly !== true ||
      !["getOrderByClientId","getAlgoOrderByClientId"].every(k=>typeof accountClient[k]==="function") ||
      !reconciler || reconciler.mode !== "demo" || reconciler.readOnly !== true ||
      typeof reconciler.reconcileIntent !== "function" ||
      typeof fetchImpl !== "function" || typeof clock !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail("INVALID_OKX_DEMO_CANCELLATION_CLIENT");
  }

  async function cancelUnfilledIntent({ intentId, fingerprint } = {}) {
    if (!text(intentId) || typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint)) {
      fail("INVALID_CANCELLATION_REQUEST");
    }
    const intent = await ledger.getIntent(intentId);
    if (!intent || intent.state !== "ACKNOWLEDGED" || intent.fingerprint !== fingerprint) {
      fail("ACKNOWLEDGED_INTENT_REQUIRED");
    }
    const proposal = intent.proposal;
    if (!proposal || proposal.mode !== "demo" || proposal.product !== "SWAP" ||
        !["BTC-USDT-SWAP","ETH-USDT-SWAP"].includes(proposal.instrumentId) ||
        !text(proposal.clientOrderId) || !text(proposal.algoClientOrderId) ||
        !text(intent.exchange_order_id ?? intent.exchangeOrderId)) {
      fail("APPROVED_DEMO_CANCEL_PROPOSAL_INVALID");
    }
    const exchangeOrderId = intent.exchange_order_id ?? intent.exchangeOrderId;
    const [orderResult, algoResult] = await Promise.all([
      accountClient.getOrderByClientId(proposal.instrumentId,proposal.clientOrderId),
      accountClient.getAlgoOrderByClientId(proposal.algoClientOrderId)
    ]);
    if (orderResult?.mode !== "demo" || orderResult.readOnly !== true ||
        orderResult.source !== "OKX_DEMO_PRIVATE_REST" || !Array.isArray(orderResult.data) ||
        orderResult.data.length !== 1 ||
        algoResult?.mode !== "demo" || algoResult.readOnly !== true ||
        algoResult.source !== "OKX_DEMO_PRIVATE_REST" || !Array.isArray(algoResult.data)) {
      await ledger.freezeScope({intentId,reason:"CANCEL_PREFLIGHT_UNTRUSTED",now:clock()});
      return Object.freeze({cancelled:false,status:"CANCEL_PREFLIGHT_UNRESOLVED",intentId});
    }
    const order = orderResult.data[0];
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_CANCELLATION_CLOCK");
    if (order.state !== "live" || order.accFillSz !== "0") {
      await ledger.freezeScope({intentId,reason:"CANCEL_PARTIAL_FILL_REQUIRES_MANUAL_REVIEW",now});
      return Object.freeze({cancelled:false,status:"PARTIAL_FILL_REQUIRES_MANUAL_REVIEW",intentId});
    }
    if (algoResult.data.length !== 0) {
      await ledger.freezeScope({intentId,reason:"UNEXPECTED_ATTACHED_ALGO_FOR_UNFILLED_PARENT",now});
      return Object.freeze({cancelled:false,status:"UNEXPECTED_ATTACHED_ALGO_REQUIRES_REVIEW",intentId});
    }
    const parentOrder = { ...order, observedAt:now };
    const claim = await ledger.claimCancellation({
      intentId,fingerprint,parentOrder,algoOrder:null,now,maxSnapshotAgeMs:5000
    });
    if (!claim?.claimed || claim.status !== "CLAIMED" ||
        claim.exchangeOrderId !== exchangeOrderId || !text(claim.operationId)) {
      return Object.freeze({cancelled:false,status:"CANCELLATION_CLAIM_REJECTED",intentId});
    }

    let signed;
    try {
      const body = JSON.stringify({
        instId:proposal.instrumentId,
        ordId:exchangeOrderId,
        clOrdId:proposal.clientOrderId
      });
      signed = await signer.signCancelOrder({
        method:"POST",path:CANCEL_PATH,body,
        proposal:{
          instrumentId:proposal.instrumentId,
          clientOrderId:proposal.clientOrderId,
          exchangeOrderId
        },
        authority:signerAuthority
      });
      if (!signed || signed.mode !== "demo" || signed.writeEnabled !== true ||
          signed.method !== "POST" || signed.path !== CANCEL_PATH || signed.body !== body ||
          signed.headers?.["x-simulated-trading"] !== "1" ||
          !text(signed.headers?.["OK-ACCESS-KEY"]) ||
          !text(signed.headers?.["OK-ACCESS-SIGN"]) ||
          !text(signed.headers?.["OK-ACCESS-TIMESTAMP"]) ||
          !text(signed.headers?.["OK-ACCESS-PASSPHRASE"])) fail("SIGNED_DEMO_CANCEL_INVARIANT_FAILED");
    } catch {
      await ledger.recordCancellationOutcome({
        intentId,operationId:claim.operationId,outcome:"UNKNOWN",now:clock()
      });
      return Object.freeze({cancelled:false,status:"CANCEL_SIGNING_UNKNOWN_SCOPE_FROZEN",intentId,operationId:claim.operationId});
    }

    const controller = new AbortController();
    let timer;
    let result;
    try {
      const timeout = new Promise((_,reject)=>{
        timer=setTimeout(()=>{controller.abort();reject(new Error("OKX_DEMO_CANCEL_TIMEOUT"));},timeoutMs);
      });
      const operation = (async()=>{
        const response = await fetchImpl(API_BASE+CANCEL_PATH,{
          method:"POST",headers:signed.headers,body:signed.body,
          redirect:"error",signal:controller.signal
        });
        return readJson(response);
      })();
      result = await Promise.race([operation,timeout]);
    } catch {
      await ledger.recordCancellationOutcome({
        intentId,operationId:claim.operationId,outcome:"UNKNOWN",now:clock()
      });
      await reconciler.reconcileIntent(intentId);
      return Object.freeze({
        cancelled:false,status:"CANCEL_OUTCOME_UNKNOWN_SCOPE_FROZEN",
        intentId,operationId:claim.operationId
      });
    } finally {
      clearTimeout(timer);
    }

    if (!result || typeof result.code !== "string" || !Array.isArray(result.data) || result.data.length !== 1) {
      await ledger.recordCancellationOutcome({
        intentId,operationId:claim.operationId,outcome:"UNKNOWN",now:clock()
      });
      await reconciler.reconcileIntent(intentId);
      return Object.freeze({cancelled:false,status:"CANCEL_RESPONSE_AMBIGUOUS_SCOPE_FROZEN",intentId,operationId:claim.operationId});
    }
    const item=result.data[0];
    if (result.code !== "0" || item?.sCode !== "0" ||
        item.clOrdId !== proposal.clientOrderId || item.ordId !== exchangeOrderId) {
      await ledger.recordCancellationOutcome({
        intentId,operationId:claim.operationId,outcome:"UNKNOWN",
        exchangeCode:typeof item?.sCode==="string"?item.sCode:result.code,now:clock()
      });
      await reconciler.reconcileIntent(intentId);
      return Object.freeze({cancelled:false,status:"CANCEL_EXCHANGE_OUTCOME_UNRESOLVED",intentId,operationId:claim.operationId});
    }
    try {
      await ledger.recordCancellationOutcome({
        intentId,operationId:claim.operationId,outcome:"ACKNOWLEDGED",
        exchangeCode:item.sCode,now:clock()
      });
    } catch {
      await ledger.freezeScope({intentId,reason:"CANCEL_ACK_LEDGER_WRITE_FAILED",now:clock()});
      return Object.freeze({cancelled:false,status:"CANCEL_ACK_LEDGER_WRITE_FAILED_SCOPE_FROZEN",intentId,operationId:claim.operationId});
    }

    let reconciliation;
    try {
      reconciliation=await reconciler.reconcileIntent(intentId);
    } catch {
      await ledger.freezeScope({intentId,reason:"CANCEL_TERMINAL_RECONCILIATION_FAILED",now:clock()});
      return Object.freeze({cancelled:false,status:"CANCEL_ACKNOWLEDGED_RECONCILIATION_FAILED_SCOPE_FROZEN",intentId,operationId:claim.operationId});
    }
    if (["CANCELED","FILLED","REJECTED"].includes(reconciliation?.state) && reconciliation?.observation) {
      try {
        const verified=await ledger.recordCancellationVerification({
          intentId,operationId:claim.operationId,observation:reconciliation.observation,now:clock()
        });
        return Object.freeze({
          cancelled:reconciliation.state==="CANCELED",
          status:"TERMINAL_STATE_VERIFIED",intentId,operationId:claim.operationId,
          terminalState:reconciliation.state,verification:verified
        });
      } catch {
        await ledger.freezeScope({intentId,reason:"CANCEL_TERMINAL_VERIFICATION_FAILED",now:clock()});
        return Object.freeze({cancelled:false,status:"CANCEL_TERMINAL_VERIFICATION_FAILED_SCOPE_FROZEN",intentId,operationId:claim.operationId});
      }
    }
    return Object.freeze({
      cancelled:false,status:"CANCEL_ACKNOWLEDGED_AWAITING_TERMINAL_READ",
      intentId,operationId:claim.operationId,reconciliation
    });
  }

  return Object.freeze({mode:"demo",writeEnabled:true,cancelUnfilledIntent});
}
