# OKX Live position-close safety specification (design only)

## Status and boundary

**Design only — not an implementation or authorization to close a position.**

This document defines a future, separately gated emergency position-close capability for the isolated OKX Live execution environment. It does not add a signer, client, HTTP route, Durable Object RPC, runtime wiring, secret, environment binding, Worker deployment, or exchange request.

The existing Live order signer only signs `POST /api/v5/trade/order` and only accepts its current protected limit-entry body. The cancel-only client in PR #99 is a separate parent-entry cancellation capability; it cannot close positions or cancel attached TP/SL algos. Do not extend either capability to perform position closure.

## API facts verified against OKX documentation

The official OKX V5 API guide documents `POST /api/v5/trade/close-position` as closing an instrument position via a **market order**. It requires `instId` and `mgnMode`; in long/short position mode, `posSide` must identify `long` or `short`. It also supports `clOrdId` and `autoCxl`; `autoCxl=false` means pending close orders are not automatically canceled by this request.

Official reference: https://my.okx.com/docs-v5/en/ (Trade → Close positions; reviewed 2026-12-13).

The endpoint's market-order semantics mean execution price/slippage cannot be bounded by a limit price in the request. Therefore this capability must be **manual, emergency-only, full-position close**, not an automated strategy exit or routine take-profit/stop-loss mechanism.

## Permitted future scope

- OKX only; isolated SWAP positions only.
- Instrument allowlist remains `BTC-USDT-SWAP` and `ETH-USDT-SWAP`.
- One exact existing position on one exact instrument and side.
- Full close of that position only. No partial close, reversal, increase, amend, transfer, or withdrawal.
- Dedicated fixed endpoint only: `POST /api/v5/trade/close-position`.
- Request fields must be constructed internally from the verified position snapshot: `instId`, `mgnMode: "isolated"`, exact `posSide`, `autoCxl: false`, and a unique `clOrdId`.
- Never accept caller-supplied host, path, request body, side, instrument, margin mode, or order size.
- Separate feature gate `OKX_LIVE_POSITION_CLOSE_WRITES_ENABLED`, default false and absent from all environments until a separately approved release.
- Separate signing capability and Durable Object one-shot claim; do not reuse the entry-order signer authority or cancel-only capability.
- Reviewer session and exact confirmation phrase `CLOSE <intentId>`; require an explicit operator action for every close.

## Mandatory preflight — otherwise fail closed

1. Validate the reviewer session, exact intent, exact confirmation phrase, emergency-stop state and one-shot claim using server time.
2. Read account mode, position mode, instrument metadata, positions, pending orders and position-attached close algos through the trusted Live read-only client.
3. Require one and only one matching position with:
   - exact allowlisted `instId`;
   - `mgnMode === "isolated"`;
   - exact `posSide` compatible with the verified account position mode;
   - strictly positive, canonical contract quantity;
   - fresh, valid exchange timestamps and internally consistent position/risk snapshots.
4. Require no ambiguous or conflicting open orders for the same instrument/position side. Do not rely on `autoCxl` to clean them up.
5. Require no active position-attached TP/SL close algos. If `closeOrderAlgo` is non-empty, stop and require a separately reviewed algo-management workflow; do not silently remove protection.
6. Require the account, position, market/risk snapshots and instrument metadata to be complete and mutually consistent. Stale, cross-margin, unsupported mode, malformed, missing or contradictory data blocks the request.
7. Capture an immutable fingerprint of the exact position identity, side, quantity, margin mode, timestamps, pending-order set and attached-algo set. Re-read immediately before the write; any difference invalidates the approval and prevents submission.
8. The emergency STOP latch may block new strategy intents while permitting only this separately authenticated risk-reducing action. The exception must be explicit and narrow in the Durable Object; never bypass the latch by rotating scope IDs or resetting it.

## One-shot execution and ambiguous outcomes

- Sign locally before claiming the one-shot write, using a dedicated signer with fixed origin and fixed path.
- After a successful durable claim, issue at most one close-position POST. Reject redirects. Do not retry after timeout, disconnect, malformed response or uncertain acknowledgement.
- Set `autoCxl: false` explicitly. This prevents the close request from silently canceling other pending close orders.
- Treat an HTTP success or OKX top-level `code === "0"` as an acknowledgement only, not proof that the position is closed.
- Record the exchange response and then reconcile using read-only order details, fills history and current positions. Correlate fills to the exact `clOrdId`, instrument, closing side and position side.
- A terminal close is verified only when:
  - exchange-side order/fill evidence is attributable to the exact close intent;
  - cumulative close fills are consistent with the captured preflight quantity and do not exceed it;
  - the exact position side is zero after reconciliation;
  - no opposite-side/reversed position was created;
  - no unexpected pending order or attached close algo remains;
  - the post-close account/position snapshot is complete and fresh.
- If the close request is acknowledged but the ledger write fails, or if any evidence is incomplete, record UNKNOWN where possible, freeze the exact execution scope where confirmed, and continue read-only reconciliation. Never issue another close POST automatically.
- If a position disappears before the write, refresh and stop; do not submit a market close against a zero or changed position.
- If any fills, position quantity, side, pending orders or attached algos differ from the approved fingerprint, freeze and require human investigation.

## Explicit non-goals

- No automatic liquidation or automatic close on a risk threshold.
- No routine exits, partial exits, trailing stops, TP/SL replacement, or cancel-and-close sequences.
- No closing a position with active attached TP/SL algo orders until a separate algo-cancel lifecycle is reviewed and proven.
- No market close without a fresh reviewer approval.
- No use of the generic entry signer, cancel signer, or arbitrary-path request helper.
- No real-money API tests. All tests must use mocked fetch, mocked clock and deterministic fixtures.

## Required implementation/test gates before a separate PR can be considered

- Dedicated close-position signer and client with fixed `openapi` regional host only after account registration region is verified.
- Separate reviewer-authenticated Durable Object capability, one-shot ledger state and audit events.
- Race tests for position changes between preflight and POST; duplicate claims; manual/external fills; partial/ambiguous close fills; opposite-side position; stale timestamps; attached TP/SL; pending close orders; malformed OKX response; timeout; ledger ACK failure; reconciliation failure; and freeze-write failure.
- Tests proving exactly zero or one POST per intent and proving no POST when any preflight gate fails.
- Independent security review, risk review, operator runbook, rollback/recovery plan and explicit owner approval.
- Demo-mode validation first. Do not use Live API credentials to test the new capability.
- Verify Live API key permissions and account region without exposing secret values. No withdrawal or transfer permission.

## Release restrictions

Until every gate above is satisfied and separately approved:
- `OKX_LIVE_POSITION_CLOSE_WRITES_ENABLED` must remain absent/false.
- Existing order-write and cancel-write gates remain disabled.
- No runtime or HTTP route may expose this capability.
- No merge/deployment is implied by this design document.
- No real-money order, close, cancel, transfer or withdrawal may be sent.
