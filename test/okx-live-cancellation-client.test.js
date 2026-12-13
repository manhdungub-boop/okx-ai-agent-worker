import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveCancellationClient } from "../src/okx-live-cancellation-client.js";

const now = 1800000000000;
const fingerprint = "a".repeat(64);
const sessionSecret = "reviewer-session-secret";
const intent = { state: "ACKNOWLEDGED", fingerprint, exchange_order_id: "123456789", proposal: {
  mode: "live", product: "SWAP", instrumentId: "BTC-USDT-SWAP", clientOrderId: "liveOrder0001",
  algoClientOrderId: "liveProtect0001", direction: "long", positionMode: "net_mode", sz: "1", px: "50000.0"
}};
const order = { instId: "BTC-USDT-SWAP", clOrdId: "liveOrder0001", ordId: "123456789", state: "live",
  accFillSz: "0", sz: "1", px: "50000.0", side: "buy", posSide: "net", tdMode: "isolated", ordType: "limit",
  cTime: String(now - 1000), uTime: String(now), attachAlgoClOrdId: "liveProtect0001" };
const tagged = data => ({ mode: "live", readOnly: true, source: "OKX_LIVE_PRIVATE_READ", data });
const terminalObservation = { verified: true, state: "CANCELED", clOrdId: "liveOrder0001", observedAt: now,
  exchangeOrderUpdatedAt: now, accountSnapshotAt: now, filledSize: "0", parentTerminal: true,
  positionReconciled: true, protectionVerified: false, positionNotionalUsdt: 0 };
function fixture(overrides = {}) {
  const calls = { events: [], fetch: 0, claims: [], outcomes: [], verified: [], freezes: [], reconciles: 0 };
  let currentNow = now;
  const ledger = {
    getIntent: async () => intent,
    claimCancellation: async input => {
      calls.events.push("claim"); calls.claims.push(input);
      if (overrides.claimError) throw new Error(overrides.claimError);
      if (overrides.enforceFreshClaim && currentNow - input.parentOrder.observedAt > 5000) throw new Error("STALE_PARENT_ORDER_SNAPSHOT");
      return overrides.claim ?? { claimed: true, status: "CLAIMED", operationId: "cancel-op-1", exchangeOrderId: "123456789" };
    },
    recordCancellationOutcome: async input => { calls.outcomes.push(input); if (overrides.outcomeError || (overrides.ackOutcomeError && input.outcome === "ACKNOWLEDGED")) throw new Error("ledger unavailable"); return { status: input.outcome, scopeFrozen: overrides.outcomeScopeFrozen ?? (input.outcome === "UNKNOWN") }; },
    recordCancellationVerification: async input => { calls.verified.push(input); if (overrides.verificationError) throw new Error("verification unavailable"); return { status: "VERIFIED_TERMINAL" }; },
    freezeScope: async input => { calls.freezes.push(input); if (overrides.freezeError) throw new Error("freeze unavailable"); return overrides.freezeResult ?? { frozen: true }; }
  };
  const accountClient = { mode: "live", readOnly: true,
    getOrderByClientId: async () => overrides.orderResult ?? tagged([...(overrides.orders ?? [order])]),
    getAlgoOrderByClientId: async () => {
      if (overrides.algoReadDelay) await overrides.algoReadDelay();
      if (overrides.advanceClockOnAlgo) currentNow += overrides.advanceClockOnAlgo;
      if (overrides.algoError) throw new Error(overrides.algoError);
      return overrides.algoResult ?? tagged([...(overrides.algos ?? [])]);
    } };
  const signer = { mode: "live", cancelWriteEnabled: true, signCancelOrder: async input => {
    calls.events.push("sign"); calls.signedInput = input;
    if (overrides.signError) throw new Error("local signing failed");
    return { mode: "live", cancelWriteEnabled: true, method: "POST", path: "/api/v5/trade/cancel-order", body: input.body,
      headers: { "content-type": "application/json", "OK-ACCESS-KEY": "key", "OK-ACCESS-SIGN": "sig",
        "OK-ACCESS-TIMESTAMP": "2026-12-13T00:00:00.000Z", "OK-ACCESS-PASSPHRASE": "pass", ...(overrides.signedHeaders ?? {}) } };
  }};
  const reconciler = { mode: "live", readOnly: true, reconcileIntent: async () => {
    calls.reconciles++;
    return overrides.reconciliation ?? { state: "CANCELED", observation: terminalObservation };
  }};
  const fetchImpl = async (url, init) => {
    calls.fetch++; calls.url = url; calls.init = init;
    if (overrides.fetchError) throw new Error("network lost");
    const payload = overrides.response ?? { code: "0", data: [{ sCode: "0", clOrdId: "liveOrder0001", ordId: "123456789" }] };
    return new Response(JSON.stringify(payload), { status: overrides.httpStatus ?? 200, headers: { "content-type": overrides.contentType ?? "application/json" } });
  };
  const client = createOkxLiveCancellationClient({ mode: "live", cancelWriteEnabled: true, signer,
    signerAuthority: Object.freeze({}), ledger, accountClient, reconciler, fetchImpl, clock: () => now, timeoutMs: 1000 });
  return { client, calls };
}
const request = (extra = {}) => ({ intentId: "intent-1", fingerprint, sessionSecret, confirmationPhrase: "CANCEL intent-1", ...extra });

test("sends one fixed Live cancel POST only after reviewer preflight, signing and durable claim", async () => {
  const { client, calls } = fixture();
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "TERMINAL_STATE_VERIFIED");
  assert.equal(result.cancelled, true);
  assert.deepEqual(calls.events, ["sign", "claim"]);
  assert.equal(calls.claims.length, 1);
  assert.equal(calls.claims[0].sessionSecret, sessionSecret);
  assert.equal(calls.claims[0].confirmationPhrase, "CANCEL intent-1");
  assert.equal(calls.fetch, 1);
  assert.equal(calls.url, "https://openapi.okx.com/api/v5/trade/cancel-order");
  assert.equal(calls.init.method, "POST");
  assert.equal(calls.init.redirect, "error");
  assert.equal(calls.init.headers["x-simulated-trading"], undefined);
  assert.equal(calls.outcomes[0].outcome, "ACKNOWLEDGED");
  assert.equal(calls.outcomes[0].sessionSecret, sessionSecret);
  assert.equal(calls.verified[0].sessionSecret, sessionSecret);
});

test("preserves parent lookup observation time when the attached-algo lookup is slower", async () => {
  let releaseAlgo;
  const algoReadDelay = () => new Promise(resolve => { releaseAlgo = resolve; });
  const { client, calls } = fixture({ algoReadDelay, advanceClockOnAlgo: 6000, enforceFreshClaim: true });
  const pending = client.cancelUnfilledIntent(request());
  await new Promise(resolve => setImmediate(resolve));
  releaseAlgo();
  const result = await pending;
  assert.equal(result.status, "CANCELLATION_CLAIM_UNRESOLVED_NO_REQUEST_SENT_SCOPE_FROZEN");
  assert.equal(calls.claims[0].parentOrder.observedAt, now);
  assert.equal(calls.claims[0].parentOrder.observedAt < now + 6000, true);
  assert.equal(calls.fetch, 0);
  assert.equal(calls.freezes.length, 1);
});

test("requires an exact reviewer confirmation and session before reading or writing", async () => {
  const { client, calls } = fixture();
  await assert.rejects(() => client.cancelUnfilledIntent(request({ sessionSecret: "" })), /REVIEWER_CONFIRMATION_REQUIRED/);
  await assert.rejects(() => client.cancelUnfilledIntent(request({ confirmationPhrase: "CANCEL something-else" })), /REVIEWER_CONFIRMATION_REQUIRED/);
  assert.equal(calls.fetch, 0); assert.equal(calls.claims.length, 0);
});

test("future or malformed exchange order timestamps are rejected before claim", async () => {
  for (const badOrder of [{ ...order, uTime: String(now + 1) }, { ...order, cTime: "invalid" }]) {
    const { client, calls } = fixture({ orders: [badOrder] });
    const result = await client.cancelUnfilledIntent(request());
    assert.equal(result.status, "PARENT_ORDER_NOT_EXACT_UNFILLED_SCOPE_FROZEN");
    assert.equal(calls.claims.length, 0); assert.equal(calls.fetch, 0);
  }
});

test("partial fill or non-live parent is never claimed or sent", async () => {
  for (const changed of [{ accFillSz: "0.1", state: "partially_filled" }, { state: "canceled" }]) {
    const { client, calls } = fixture({ orders: [{ ...order, ...changed }] });
    const result = await client.cancelUnfilledIntent(request());
    assert.equal(result.status, "PARENT_ORDER_NOT_EXACT_UNFILLED_SCOPE_FROZEN");
    assert.equal(calls.claims.length, 0); assert.equal(calls.fetch, 0);
  }
});

test("an attached algo or untrusted account response fails closed before claim", async () => {
  const a = fixture({ algos: [{ algoClOrdId: "liveProtect0001" }] });
  const result = await a.client.cancelUnfilledIntent(request());
  assert.equal(result.status, "ATTACHED_ALGO_REQUIRES_MANUAL_REVIEW_SCOPE_FROZEN");
  assert.equal(a.calls.fetch, 0); assert.equal(a.calls.claims.length, 0);
  const b = fixture({ orderResult: { mode: "live", readOnly: false, source: "UNTRUSTED", data: [order] } });
  const result2 = await b.client.cancelUnfilledIntent(request());
  assert.equal(result2.status, "CANCEL_PREFLIGHT_UNRESOLVED_SCOPE_FROZEN");
  assert.equal(b.calls.fetch, 0); assert.equal(b.calls.claims.length, 0);
});

test("exact OKX algo-not-found 51603 is treated as confirmed absence", async () => {
  const { client, calls } = fixture({ algoError: "OKX_LIVE_API_ERROR_51603" });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "TERMINAL_STATE_VERIFIED");
  assert.equal(calls.claims.length, 1);
  assert.equal(calls.fetch, 1);
});

test("non-51603 algo errors still freeze and stop before claim or POST", async () => {
  const { client, calls } = fixture({ algoError: "OKX_LIVE_API_ERROR_51000" });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "CANCEL_PREFLIGHT_UNRESOLVED_SCOPE_FROZEN");
  assert.equal(calls.claims.length, 0);
  assert.equal(calls.fetch, 0);
  assert.equal(calls.freezes.length, 1);
});

test("failed scope-freeze write is reported as unconfirmed and never as frozen", async () => {
  const { client, calls } = fixture({ freezeError: true, orderResult: { mode: "live", readOnly: false, source: "UNTRUSTED", data: [order] } });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "CANCEL_PREFLIGHT_UNRESOLVED_FREEZE_UNCONFIRMED");
  assert.equal(result.freezeConfirmed, false);
  assert.equal(calls.claims.length, 0);
  assert.equal(calls.fetch, 0);
});

test("local signing failure and simulated-trading header never reach the ledger claim or network", async () => {
  const a = fixture({ signError: true });
  await assert.rejects(() => a.client.cancelUnfilledIntent(request()), /LOCAL_SIGNING_FAILED_NO_REQUEST_SENT/);
  assert.equal(a.calls.claims.length, 0); assert.equal(a.calls.fetch, 0);
  const b = fixture({ signedHeaders: { "x-simulated-trading": "1" } });
  await assert.rejects(() => b.client.cancelUnfilledIntent(request()), /LOCAL_SIGNING_FAILED_NO_REQUEST_SENT/);
  assert.equal(b.calls.claims.length, 0); assert.equal(b.calls.fetch, 0);
});

test("Kill Switch or reviewer RPC rejection freezes and stops before any exchange request", async () => {
  const { client, calls } = fixture({ claimError: "OPERATOR_KILL_SWITCH_REQUIRED" });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "CANCELLATION_CLAIM_UNRESOLVED_NO_REQUEST_SENT_SCOPE_FROZEN");
  assert.equal(calls.fetch, 0);
  assert.equal(calls.claims.length, 1);
  assert.equal(calls.freezes.length, 1);
});

test("private read transport failure freezes and stops before claim or POST", async () => {
  const { client, calls } = fixture();
  // Replace the fixture's client dependency by building one with a failing read-only adapter.
  const ledger = { getIntent: async () => intent, claimCancellation: async () => { throw new Error("must not claim"); },
    recordCancellationOutcome: async () => ({}), recordCancellationVerification: async () => ({}), freezeScope: async input => { calls.freezes.push(input); return { frozen: true }; } };
  const signer = { mode: "live", cancelWriteEnabled: true, signCancelOrder: async () => { throw new Error("must not sign"); } };
  const client2 = createOkxLiveCancellationClient({ mode: "live", cancelWriteEnabled: true, signer, signerAuthority: {}, ledger,
    accountClient: { mode: "live", readOnly: true, getOrderByClientId: async () => { throw new Error("read failed"); }, getAlgoOrderByClientId: async () => tagged([]) },
    reconciler: { mode: "live", readOnly: true, reconcileIntent: async () => ({}) }, fetchImpl: async () => { throw new Error("must not fetch"); }, clock: () => now });
  const result = await client2.cancelUnfilledIntent(request());
  assert.equal(result.status, "CANCEL_PREFLIGHT_UNRESOLVED_SCOPE_FROZEN");
  assert.equal(calls.fetch, 0); assert.equal(calls.freezes.length, 1);
});

test("unknown transport outcome records UNKNOWN, reconciles read-only, and never retries POST", async () => {
  const { client, calls } = fixture({ fetchError: true, reconciliation: { status: "ATTENTION_REQUIRED" } });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "CANCEL_OUTCOME_UNKNOWN_SCOPE_FROZEN");
  assert.equal(calls.fetch, 1); assert.equal(calls.outcomes[0].outcome, "UNKNOWN"); assert.equal(calls.reconciles, 1);
  assert.equal(result.scopeFreezeConfirmed, true);
});

test("exchange rejection remains UNKNOWN until read-only reconciliation", async () => {
  const { client, calls } = fixture({ response: { code: "1", data: [{ sCode: "51000", clOrdId: "liveOrder0001", ordId: "123456789" }] }, reconciliation: { status: "ATTENTION_REQUIRED" } });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "CANCEL_EXCHANGE_OUTCOME_UNRESOLVED_SCOPE_FROZEN");
  assert.equal(calls.fetch, 1); assert.equal(calls.outcomes[0].outcome, "UNKNOWN");
});

test("zero-fill canceled or rejected parent with zero exposure can be terminally verified", async () => {
  for (const state of ["CANCELED", "REJECTED"]) {
    const observation = { ...terminalObservation, state, protectionVerified: false, positionNotionalUsdt: 0 };
    const { client, calls } = fixture({ reconciliation: { state, observation } });
    const result = await client.cancelUnfilledIntent(request());
    assert.equal(result.status, "TERMINAL_STATE_VERIFIED");
    assert.equal(calls.verified.length, 1);
    assert.equal(result.cancelled, state === "CANCELED");
  }
});

test("positive fill or exposure requires independently verified protection", async () => {
  for (const observation of [
    { ...terminalObservation, filledSize: "0.5", positionNotionalUsdt: 1000, protectionVerified: false },
    { ...terminalObservation, state: "FILLED", filledSize: "1", positionNotionalUsdt: 1000, protectionVerified: false }
  ]) {
    const state = observation.state;
    const { client, calls } = fixture({ reconciliation: { state, observation } });
    const result = await client.cancelUnfilledIntent(request());
    assert.equal(result.status, "CANCEL_ACKNOWLEDGED_AWAITING_TERMINAL_READ");
    assert.equal(calls.verified.length, 0);
  }
});

test("terminal identity and position evidence must match the expected parent", async () => {
  for (const weak of [
    { ...terminalObservation, positionReconciled: false },
    { ...terminalObservation, clOrdId: "different-parent" },
    { ...terminalObservation, state: "FILLED" }
  ]) {
    const { client, calls } = fixture({ reconciliation: { state: "CANCELED", observation: weak } });
    const result = await client.cancelUnfilledIntent(request());
    assert.equal(result.status, "CANCEL_ACKNOWLEDGED_AWAITING_TERMINAL_READ");
    assert.equal(calls.verified.length, 0);
  }
});

test("ambiguous claim response freezes and sends no exchange request", async () => {
  const { client, calls } = fixture({ claim: { claimed: true, status: "CLAIMED" } });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "CANCELLATION_CLAIM_RESPONSE_AMBIGUOUS_NO_REQUEST_SENT_SCOPE_FROZEN");
  assert.equal(calls.fetch, 0); assert.equal(calls.freezes.length, 1);
});

test("nonterminal reconciliation remains pending after a valid exchange acknowledgement", async () => {
  const { client, calls } = fixture({ reconciliation: { status: "RECONCILED", state: "ACKNOWLEDGED" } });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.status, "CANCEL_ACKNOWLEDGED_AWAITING_TERMINAL_READ");
  assert.equal(calls.outcomes[0].outcome, "ACKNOWLEDGED"); assert.equal(calls.verified.length, 0);
});

test("attempts read-only reconciliation after exchange ACK ledger write failure", async () => {
  const { client, calls } = fixture({ ackOutcomeError: true });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(calls.outcomes[0].outcome, "ACKNOWLEDGED");
  assert.equal(calls.outcomes[1].outcome, "UNKNOWN");
  assert.equal(calls.reconciles, 1);
  assert.equal(calls.verified.length, 1);
  assert.equal(result.status, "TERMINAL_STATE_VERIFIED");
  assert.equal(result.scopeFreezeConfirmed, true);
});

test("freezes and still reconciles when both ACK and UNKNOWN ledger writes fail", async () => {
  const { client, calls } = fixture({ outcomeError: true, verificationError: true });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(calls.reconciles, 1);
  assert.equal(calls.freezes.length >= 2, true);
  assert.equal(result.status, "CANCEL_ACK_LEDGER_WRITE_FAILED_SCOPE_FROZEN");
});

test("cancel client requires independent flag and does not accept order-write mode as a substitute", () => {
  assert.throws(() => createOkxLiveCancellationClient({ mode: "live", cancelWriteEnabled: false }), /LIVE_CANCEL_WRITES_DISABLED/);
  assert.throws(() => createOkxLiveCancellationClient({ mode: "demo", cancelWriteEnabled: true }), /LIVE_MODE_REQUIRED/);
});


test("unknown cancel outcome never claims scope frozen without confirmed ledger or freeze evidence", async () => {
  const { client } = fixture({ fetchError: true, reconciliation: { status: "ATTENTION_REQUIRED" }, outcomeScopeFrozen: false, freezeError: true });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.scopeFreezeConfirmed, false);
  assert.equal(result.status, "CANCEL_OUTCOME_UNKNOWN_FREEZE_UNCONFIRMED");
  assert.equal(result.status.endsWith("_SCOPE_FROZEN"), false);
});


test("includes reconciler-confirmed scope freeze in unknown outcome status", async () => {
  const { client } = fixture({
    fetchError: true,
    reconciliation: { status: "ATTENTION_REQUIRED", scopeFrozen: true },
    outcomeScopeFrozen: false
  });
  const result = await client.cancelUnfilledIntent(request());
  assert.equal(result.scopeFreezeConfirmed, true);
  assert.equal(result.status, "CANCEL_OUTCOME_UNKNOWN_SCOPE_FROZEN");
});
