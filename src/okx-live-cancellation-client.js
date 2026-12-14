const API_BASE = "https://openapi.okx.com";
const CANCEL_PATH = "/api/v5/trade/cancel-order";
const MAX_RESPONSE_BYTES = 16384;
const INSTRUMENTS = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
function fail(code) { throw new Error(code); }
const text = value => typeof value === "string" && value.trim().length > 0;
const decimal = value => typeof value === "string" && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value);
function compareDecimal(a, b) {
  if (!decimal(a) || !decimal(b)) fail("LIVE_CANCEL_ORDER_DECIMAL_INVALID");
  const [aw, af = ""] = a.split("."), [bw, bf = ""] = b.split("."), scale = Math.max(af.length, bf.length);
  const x = BigInt(aw + af.padEnd(scale, "0")), y = BigInt(bw + bf.padEnd(scale, "0"));
  return x < y ? -1 : x > y ? 1 : 0;
}
async function readJson(response) {
  if (!response || response.status !== 200 || response.ok !== true) fail("OKX_LIVE_CANCEL_HTTP_UNRESOLVED");
  const type = response.headers?.get?.("content-type") ?? "";
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(type)) fail("OKX_LIVE_CANCEL_CONTENT_TYPE_INVALID");
  const length = response.headers?.get?.("content-length");
  if (length !== null && length !== undefined) {
    const n = Number(length);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_RESPONSE_BYTES) fail("OKX_LIVE_CANCEL_RESPONSE_TOO_LARGE");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) fail("OKX_LIVE_CANCEL_RESPONSE_TOO_LARGE");
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { fail("OKX_LIVE_CANCEL_RESPONSE_INVALID"); }
}

/**
 * Unexposed Live cancellation client. It can issue one exact parent-order cancel
 * after reviewer authorization and a fresh read-only, unfilled-order preflight.
 * It cannot place/amend orders, cancel algos, close positions, transfer, or withdraw.
 */
export function createOkxLiveCancellationClient({
  mode, cancelWriteEnabled, signer, signerAuthority, ledger, accountClient,
  reconciler, fetchImpl = globalThis.fetch, clock = () => Date.now(), timeoutMs = 8000
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (cancelWriteEnabled !== true) fail("LIVE_CANCEL_WRITES_DISABLED");
  if (!signer || signer.mode !== "live" || signer.cancelWriteEnabled !== true || typeof signer.signCancelOrder !== "function" ||
      !signerAuthority || typeof signerAuthority !== "object" || !ledger ||
      !["getIntent", "claimCancellation", "recordCancellationOutcome", "recordCancellationVerification", "freezeScope"].every(k => typeof ledger[k] === "function") ||
      !accountClient || accountClient.mode !== "live" || accountClient.readOnly !== true ||
      !["getOrderByClientId", "getAlgoOrderByClientId"].every(k => typeof accountClient[k] === "function") ||
      !reconciler || reconciler.mode !== "live" || reconciler.readOnly !== true || typeof reconciler.reconcileIntent !== "function" ||
      typeof fetchImpl !== "function" || typeof clock !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    fail("INVALID_OKX_LIVE_CANCELLATION_CLIENT");
  }

  async function freeze(intentId, reason) {
    try {
      const result = await ledger.freezeScope({ intentId, reason, now: clock() });
      return result?.frozen === true;
    } catch { return false; }
  }
  async function finishReconciliation({ intentId, operationId, sessionSecret, expectedClientOrderId }) {
    let reconciliation;
    try { reconciliation = await reconciler.reconcileIntent(intentId); }
    catch {
      const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_TERMINAL_RECONCILIATION_FAILED");
      return Object.freeze({ cancelled: false, status: freezeConfirmed ? "CANCEL_RECONCILIATION_FAILED_SCOPE_FROZEN" : "CANCEL_RECONCILIATION_FAILED_FREEZE_UNCONFIRMED", intentId, operationId, freezeConfirmed });
    }
    const observation = reconciliation?.observation;
    const terminalState = reconciliation?.state;
    const zeroFill = decimal(observation?.filledSize) && compareDecimal(observation.filledSize, "0") === 0;
    const positiveFill = decimal(observation?.filledSize) && compareDecimal(observation.filledSize, "0") > 0;
    const zeroExposure = observation?.positionNotionalUsdt === 0;
    const terminalWithoutExposure = ["CANCELED", "REJECTED"].includes(terminalState) && zeroFill && zeroExposure;
    const protectionEvidenceValid = observation?.protectionVerified === true || terminalWithoutExposure;
    const fillEvidenceValid = terminalState === "FILLED" ? positiveFill :
      ["CANCELED", "REJECTED"].includes(terminalState) && (terminalWithoutExposure || (positiveFill && observation?.protectionVerified === true));
    const terminalEvidenceValid = ["CANCELED", "FILLED", "REJECTED"].includes(terminalState) &&
      observation?.verified === true && observation?.state === terminalState &&
      observation?.clOrdId === expectedClientOrderId && observation?.parentTerminal === true &&
      observation?.positionReconciled === true && protectionEvidenceValid && fillEvidenceValid;
    if (terminalEvidenceValid) {
      try {
        const verification = await ledger.recordCancellationVerification({ intentId, operationId, observation, sessionSecret });
        return Object.freeze({ cancelled: reconciliation.state === "CANCELED", status: "TERMINAL_STATE_VERIFIED", intentId, operationId, terminalState: reconciliation.state, verification });
      } catch {
        const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_TERMINAL_VERIFICATION_FAILED");
        return Object.freeze({ cancelled: false, status: freezeConfirmed ? "CANCEL_VERIFICATION_FAILED_SCOPE_FROZEN" : "CANCEL_VERIFICATION_FAILED_FREEZE_UNCONFIRMED", intentId, operationId, freezeConfirmed });
      }
    }
    return Object.freeze({ cancelled: false, status: "CANCEL_ACKNOWLEDGED_AWAITING_TERMINAL_READ", intentId, operationId, reconciliation });
  }
  async function markUnknown({ intentId, operationId, sessionSecret, expectedClientOrderId, exchangeCode = null, status, freezeConfirmed = false }) {
    try {
      const outcome = await ledger.recordCancellationOutcome({ intentId, operationId, outcome: "UNKNOWN", exchangeCode, sessionSecret });
      freezeConfirmed = outcome?.scopeFrozen === true || freezeConfirmed;
    } catch { freezeConfirmed = (await freeze(intentId, "LIVE_CANCEL_UNKNOWN_OUTCOME_LEDGER_WRITE_FAILED")) || freezeConfirmed; }
    const result = await finishReconciliation({ intentId, operationId, sessionSecret, expectedClientOrderId });
    freezeConfirmed = freezeConfirmed || result?.scopeFrozen === true || result?.reconciliation?.scopeFrozen === true;
    if (result.status === "TERMINAL_STATE_VERIFIED") return Object.freeze({ ...result, scopeFreezeConfirmed: freezeConfirmed });
    const requestedStatus = status || (freezeConfirmed ? "CANCEL_OUTCOME_UNKNOWN_SCOPE_FROZEN" : "CANCEL_OUTCOME_UNKNOWN_FREEZE_UNCONFIRMED");
    const honestStatus = freezeConfirmed
      ? requestedStatus.replace(/_FREEZE_UNCONFIRMED$/, "_SCOPE_FROZEN")
      : requestedStatus.replace(/_SCOPE_FROZEN$/, "_FREEZE_UNCONFIRMED");
    return Object.freeze({ ...result, status: honestStatus, scopeFreezeConfirmed: freezeConfirmed });
  }

  async function cancelUnfilledIntent({ intentId, fingerprint, sessionSecret, confirmationPhrase } = {}) {
    if (!text(intentId) || typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint) ||
        !text(sessionSecret) || confirmationPhrase !== "CANCEL " + intentId) fail("LIVE_CANCEL_REVIEWER_CONFIRMATION_REQUIRED");
    const intent = await ledger.getIntent(intentId);
    if (!intent || intent.state !== "ACKNOWLEDGED" || intent.fingerprint !== fingerprint) fail("ACKNOWLEDGED_LIVE_INTENT_REQUIRED");
    const proposal = intent.proposal;
    const exchangeOrderId = intent.exchange_order_id ?? intent.exchangeOrderId;
    if (!proposal || proposal.mode !== "live" || proposal.product !== "SWAP" || !INSTRUMENTS.has(proposal.instrumentId) ||
        !text(proposal.clientOrderId) || !text(proposal.algoClientOrderId) || !/^\d{1,24}$/.test(exchangeOrderId || "") ||
        !decimal(proposal.sz) || !decimal(proposal.px) || !["long", "short"].includes(proposal.direction) ||
        !["net_mode", "long_short_mode"].includes(proposal.positionMode)) fail("APPROVED_LIVE_CANCEL_PROPOSAL_INVALID");

    let orderResult, algoResult, parentObservedAt;
    try {
      const parentLookup = accountClient.getOrderByClientId(proposal.instrumentId, proposal.clientOrderId)
        .then(result => ({ result, observedAt: clock() }));
      const algoLookup = Promise.resolve()
        .then(() => accountClient.getAlgoOrderByClientId(proposal.algoClientOrderId))
        .catch(error => {
          if (error instanceof Error && error.message === "OKX_LIVE_API_ERROR_51603") {
            return Object.freeze({ source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true, data: [] });
          }
          throw error;
        });
      const [parentSnapshot, algoSnapshot] = await Promise.all([parentLookup, algoLookup]);
      orderResult = parentSnapshot.result;
      parentObservedAt = parentSnapshot.observedAt;
      algoResult = algoSnapshot;
    } catch {
      const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_PREFLIGHT_READ_FAILED");
      return Object.freeze({ cancelled: false, status: freezeConfirmed ? "CANCEL_PREFLIGHT_UNRESOLVED_SCOPE_FROZEN" : "CANCEL_PREFLIGHT_UNRESOLVED_FREEZE_UNCONFIRMED", intentId, freezeConfirmed });
    }
    if (orderResult?.mode !== "live" || orderResult.readOnly !== true || orderResult.source !== "OKX_LIVE_PRIVATE_READ" ||
        !Array.isArray(orderResult.data) || orderResult.data.length !== 1 ||
        algoResult?.mode !== "live" || algoResult.readOnly !== true || algoResult.source !== "OKX_LIVE_PRIVATE_READ" ||
        !Array.isArray(algoResult.data)) {
      const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_PREFLIGHT_UNTRUSTED");
      return Object.freeze({ cancelled: false, status: freezeConfirmed ? "CANCEL_PREFLIGHT_UNRESOLVED_SCOPE_FROZEN" : "CANCEL_PREFLIGHT_UNRESOLVED_FREEZE_UNCONFIRMED", intentId, freezeConfirmed });
    }
    const order = orderResult.data[0];
    const now = clock();
    const createdAt = Number(order?.cTime), updatedAt = Number(order?.uTime);
    const expectedPosSide = proposal.positionMode === "net_mode" ? "net" : proposal.direction;
    if (!order || typeof order !== "object" || Array.isArray(order) ||
        !Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(parentObservedAt) || parentObservedAt <= 0 ||
        parentObservedAt > now || !Number.isSafeInteger(createdAt) || !Number.isSafeInteger(updatedAt) ||
        createdAt <= 0 || updatedAt < createdAt || updatedAt > now ||
        order.instId !== proposal.instrumentId || order.clOrdId !== proposal.clientOrderId || order.ordId !== exchangeOrderId ||
        order.state !== "live" || !decimal(order.accFillSz) || compareDecimal(order.accFillSz, "0") !== 0 ||
        order.side !== (proposal.direction === "long" ? "buy" : "sell") || order.posSide !== expectedPosSide ||
        order.tdMode !== "isolated" || order.ordType !== "limit" || order.attachAlgoClOrdId !== proposal.algoClientOrderId ||
        !decimal(order.sz) || compareDecimal(order.sz, proposal.sz) !== 0 ||
        !decimal(order.px) || compareDecimal(order.px, proposal.px) !== 0) {
      const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_PARENT_ORDER_NOT_EXACT_UNFILLED");
      return Object.freeze({ cancelled: false, status: freezeConfirmed ? "PARENT_ORDER_NOT_EXACT_UNFILLED_SCOPE_FROZEN" : "PARENT_ORDER_NOT_EXACT_UNFILLED_FREEZE_UNCONFIRMED", intentId, freezeConfirmed });
    }
    if (algoResult.data.length !== 0) {
      const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_UNEXPECTED_ATTACHED_ALGO");
      return Object.freeze({ cancelled: false, status: freezeConfirmed ? "ATTACHED_ALGO_REQUIRES_MANUAL_REVIEW_SCOPE_FROZEN" : "ATTACHED_ALGO_REQUIRES_MANUAL_REVIEW_FREEZE_UNCONFIRMED", intentId, freezeConfirmed });
    }

    const body = JSON.stringify({ instId: proposal.instrumentId, ordId: exchangeOrderId, clOrdId: proposal.clientOrderId });
    let signed;
    try {
      signed = await signer.signCancelOrder({ method: "POST", path: CANCEL_PATH, body,
        proposal: { instrumentId: proposal.instrumentId, exchangeOrderId, clientOrderId: proposal.clientOrderId }, authority: signerAuthority });
      if (!signed || signed.mode !== "live" || signed.cancelWriteEnabled !== true || signed.method !== "POST" ||
          signed.path !== CANCEL_PATH || signed.body !== body || signed.headers?.["x-simulated-trading"] !== undefined ||
          !text(signed.headers?.["OK-ACCESS-KEY"]) || !text(signed.headers?.["OK-ACCESS-SIGN"]) ||
          !text(signed.headers?.["OK-ACCESS-TIMESTAMP"]) || !text(signed.headers?.["OK-ACCESS-PASSPHRASE"]) ||
          signed.headers?.["content-type"] !== "application/json") fail("SIGNED_LIVE_CANCEL_INVARIANT_FAILED");
    } catch { fail("LIVE_CANCEL_LOCAL_SIGNING_FAILED_NO_REQUEST_SENT"); }

    let claim;
    try {
      claim = await ledger.claimCancellation({
        intentId, fingerprint, parentOrder: { ...order, observedAt: parentObservedAt }, algoOrder: null,
        emergencyStopRequired: true, confirmationPhrase, sessionSecret
      });
    } catch {
      const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_CLAIM_UNRESOLVED_NO_REQUEST_SENT");
      return Object.freeze({ cancelled: false, status: freezeConfirmed ? "CANCELLATION_CLAIM_UNRESOLVED_NO_REQUEST_SENT_SCOPE_FROZEN" : "CANCELLATION_CLAIM_UNRESOLVED_NO_REQUEST_SENT_FREEZE_UNCONFIRMED", intentId, freezeConfirmed });
    }
    if (!claim?.claimed || claim.status !== "CLAIMED" || claim.exchangeOrderId !== exchangeOrderId || !text(claim.operationId)) {
      const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_CLAIM_RESPONSE_AMBIGUOUS_NO_REQUEST_SENT");
      return Object.freeze({ cancelled: false, status: freezeConfirmed ? "CANCELLATION_CLAIM_RESPONSE_AMBIGUOUS_NO_REQUEST_SENT_SCOPE_FROZEN" : "CANCELLATION_CLAIM_RESPONSE_AMBIGUOUS_NO_REQUEST_SENT_FREEZE_UNCONFIRMED", intentId, freezeConfirmed });
    }

    const controller = new AbortController();
    let timer;
    let result;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error("OKX_LIVE_CANCEL_TIMEOUT")); }, timeoutMs);
      });
      const operation = (async () => {
        const response = await fetchImpl(API_BASE + CANCEL_PATH, {
          method: "POST", headers: signed.headers, body: signed.body, redirect: "error", signal: controller.signal
        });
        return readJson(response);
      })();
      result = await Promise.race([operation, timeout]);
    } catch {
      return markUnknown({ intentId, operationId: claim.operationId, sessionSecret, expectedClientOrderId: proposal.clientOrderId, status: "CANCEL_OUTCOME_UNKNOWN_SCOPE_FROZEN" });
    } finally { clearTimeout(timer); }

    if (!result || typeof result.code !== "string" || !Array.isArray(result.data) || result.data.length !== 1) {
      return markUnknown({ intentId, operationId: claim.operationId, sessionSecret, expectedClientOrderId: proposal.clientOrderId, status: "CANCEL_RESPONSE_AMBIGUOUS_SCOPE_FROZEN" });
    }
    const item = result.data[0];
    if (result.code !== "0" || item?.sCode !== "0" || item.clOrdId !== proposal.clientOrderId || item.ordId !== exchangeOrderId) {
      return markUnknown({ intentId, operationId: claim.operationId, sessionSecret, expectedClientOrderId: proposal.clientOrderId,
        exchangeCode: typeof item?.sCode === "string" ? item.sCode : result.code,
        status: "CANCEL_EXCHANGE_OUTCOME_UNRESOLVED_SCOPE_FROZEN" });
    }
    try { await ledger.recordCancellationOutcome({ intentId, operationId: claim.operationId, outcome: "ACKNOWLEDGED", exchangeCode: item.sCode, sessionSecret }); }
    catch {
      const freezeConfirmed = await freeze(intentId, "LIVE_CANCEL_ACK_LEDGER_WRITE_FAILED");
      return markUnknown({ intentId, operationId: claim.operationId, sessionSecret,
        expectedClientOrderId: proposal.clientOrderId, status: freezeConfirmed ? "CANCEL_ACK_LEDGER_WRITE_FAILED_SCOPE_FROZEN" : "CANCEL_ACK_LEDGER_WRITE_FAILED_FREEZE_UNCONFIRMED", freezeConfirmed });
    }
    return finishReconciliation({ intentId, operationId: claim.operationId, sessionSecret, expectedClientOrderId: proposal.clientOrderId });
  }
  return Object.freeze({ mode: "live", cancelWriteEnabled: true, cancelUnfilledIntent });
}
