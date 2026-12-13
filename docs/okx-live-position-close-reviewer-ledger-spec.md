# OKX Live Position-Close Reviewer and One-Shot Ledger — Design Specification

Status: design only; not an authorization to implement or execute Live orders.

## Scope

Define the missing authorization and durable state boundary required before any Live position-close client can be considered. This document does not add code, bindings, routes, API calls, or Worker configuration.

Supported instrument scope remains limited to BTC-USDT-SWAP and ETH-USDT-SWAP, isolated margin, and an explicitly identified long or short position. The close endpoint remains `POST /api/v5/trade/close-position`; `autoCxl` must remain `false`. No market-wide close, batch close, cross-margin close, or implicit cancellation is in scope.

## Required separation of authority

The reviewer Durable Object must create a new private, unforgeable position-close authority object. It must not reuse the entry approval authority or emergency-cancellation authority. The object must never be serialized, returned by RPC, accepted from caller input, or stored in D1/DO SQL.

Every mutating close-ledger method must require this exact private authority identity. Public RPC methods must first validate the Google reviewer session using the existing server-side session verifier, discard `sessionSecret` before forwarding data, and derive the reviewer identity from the verified session—not from caller-supplied fields.

Required reviewer RPC surface (names are provisional):

- `claimExecutionPositionClose`: require exact phrase `CLOSE <intentId>`; derive time from the server clock; reject invalid clocks; require a fresh server-validated position preflight no older than 5 seconds; then call the ledger with the private close authority.
- `recordExecutionPositionCloseOutcome`: reviewer-authenticated, server-timestamped, authority-gated outcome recording.
- `recordExecutionPositionCloseVerification`: reviewer-authenticated, server-timestamped, authority-gated read-only reconciliation result.
- Read-only inspection methods may expose sanitized close state and event history, never secrets or authority objects.

No close RPC may be added to a public HTTP route as part of this design stage.

## Separate durable one-shot ledger

Use a distinct close operation namespace/table set in the execution Durable Object. Do not overload entry submission or cancellation rows/events. The claim must be atomic under the DO storage transaction and unique for the intent plus position identity.

Minimum durable fields:

- scope ID and intent ID;
- deterministic close operation ID;
- instrument, margin mode, position side, position quantity and position fingerprint;
- source exchange snapshot timestamp and server observation timestamp;
- reviewer subject and confirmation record;
- claim state and immutable claim timestamp;
- request-attempt marker, outcome classification, and reconciliation evidence;
- append-only event sequence and stable event IDs.

The ledger must reject a second claim or any attempt to mutate the immutable position fingerprint after claim. A successful claim is consumed before any network request is attempted. The ledger must never release a claim merely because a client timed out or crashed.

## Trusted preflight and race controls

The caller must not be allowed to assert that a position snapshot is fresh. The future orchestration layer must obtain the position from the configured OKX regional host using a read-only authenticated request, validate the response schema and timestamp, and create a canonical fingerprint over account scope, instrument, margin mode, position side, position quantity, and relevant attached TP/SL state.

Immediately before claim, the reviewer DO must validate the preflight provenance and freshness. The claim transaction must compare the current approved intent and exact fingerprint to the values reviewed. If the position changes, disappears, becomes smaller/larger, changes side, or gains conflicting attached orders, reject and require a new review.

No client-side timestamp or caller-supplied boolean may substitute for this server-side validation.

## Single-request invariant

After a successful one-shot claim:

1. Construct the exact canonical close-position body from the claimed immutable snapshot.
2. Permit at most one POST attempt.
3. Do not retry on timeout, transport error, 5xx, malformed response, or process restart.
4. Persist the attempt marker before dispatch so crash recovery cannot submit again.
5. Classify ambiguous results as `UNKNOWN`, freeze the affected close scope, and require read-only reconciliation.
6. Never automatically cancel attached TP/SL orders; `autoCxl:false` remains mandatory.
7. Never convert a close failure into an entry, reversal, or opposite-side order.

## Reconciliation and terminal states

A future read-only reconciliation worker must query the exact instrument/position and relevant order/fill history. It must prove whether the targeted position is fully closed, partially reduced, unchanged, or otherwise ambiguous. A terminal success requires exchange evidence that the targeted position quantity is zero and that the close operation maps to the intended position fingerprint. Partial reduction is not success and must not trigger an automatic second close.

If the evidence is stale, incomplete, contradictory, or unavailable, retain `UNKNOWN` and keep the close scope frozen. No automatic retry or automatic second close is permitted.

## Required test matrix before implementation can be considered

- unauthenticated, expired, revoked, and unauthorized reviewer sessions;
- wrong confirmation phrase, wrong intent ID, and caller-forged reviewer identity;
- authority forgery, authority reuse across entry/cancel/close, and serialization attempts;
- duplicate and concurrent claim races;
- stale, future-dated, malformed, or caller-forged preflight;
- position quantity/side/instrument/margin/fingerprint changes between review and claim;
- attached TP/SL and conflicting open orders;
- invalid clock boundaries and server clock regression;
- crash after claim, crash after attempt marker, timeout, connection reset, 5xx, malformed response;
- partial close, full close, unchanged position, delayed fills, and contradictory reconciliation;
- no second POST after any ambiguous outcome;
- append-only audit event ordering and idempotent read-only reconciliation;
- explicit proof that no HTTP route, scheduler, background task, or entry/cancel code path can invoke the close path.

## Release gates

This design is not sufficient for Live readiness. Before any implementation can be considered:

- independent security review of the exact final implementation commit;
- deterministic unit and concurrency tests plus Preview-only integration tests;
- verified OKX account region and matching API host;
- verified account mode, permissions, instrument metadata, position mode, and attached-order semantics;
- explicit operator UX and emergency freeze/reconciliation procedures;
- all Live write gates remain absent/false until separate authorization;
- no merge, deploy, secrets/bindings changes, DNS/Production changes, or real-money action without separate explicit approval.

## Current restrictions

This PR is documentation-only. It does not modify source, tests, configuration, secrets, Durable Object bindings, routes, DNS, Worker deployments, or Production resources. It makes no OKX API calls and performs no trading. No paid services or credits are used.
