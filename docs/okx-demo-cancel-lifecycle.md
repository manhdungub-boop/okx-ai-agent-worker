# OKX Demo cancellation lifecycle — implementation gate

This design is intentionally stricter than a direct exchange cancel call. The signer in this branch is only a cryptographic building block; it is not a complete cancellation workflow.

## Required sequence

1. Authenticate the same-origin reviewer request and bind it to an existing Demo intent.
2. Read the parent order by the stored `instId` + `clOrdId`; require exactly one row and verify `ordId`, side, isolated margin, size, and instrument against the immutable approved intent.
3. Read the attached TP/SL algo order independently by `algoClOrdId`; require exact identity and verify its current state and protection parameters.
4. Atomically claim a one-shot cancellation operation in the execution Durable Object. The claim must be unique per intent + parent order + operation type, must reject duplicate/replayed requests, and must be durable before any network write.
5. Submit exactly one fixed Demo cancel request using the fixed-path signer. Never automatically retry after an ambiguous network outcome.
6. Independently re-read the parent order until the exchange reports a terminal state. A cancel API acknowledgement is not proof of cancellation.
7. If the parent order has partial fills, retain/verify protection for the actual remaining position. Do not cancel attached TP/SL protection merely because the unfilled parent remainder was canceled.
8. If a parent is fully filled, verify actual position quantity and both TP/SL algo-order state/size. Any missing, mismatched, or ambiguous protection freezes the account scope and requires manual review.
9. Cancel attached TP/SL algo orders only under a separately claimed, separately signed, independently verified operation after proving the corresponding position is flat or the protection is no longer required. Never infer this from parent cancellation alone.
10. Append the exchange observations and operation outcomes to the durable event ledger; keep reservations until independent reconciliation proves the exposure and protection state.

## Required tests

- duplicate and concurrent cancellation requests produce at most one network write
- wrong instrument, client order ID, exchange order ID, or account scope is rejected
- stale parent/algo observations are rejected
- cancel acknowledgement without terminal parent state remains unresolved
- partial fill preserves protective orders and freezes on protection mismatch
- filled parent with partial/flat position ambiguity retains reservation and freezes
- TP and SL algo orders are queried and canceled independently
- timeout, disconnect, malformed response, and ambiguous exchange response never cause automatic retry
- restart/replay after durable claim never emits a second cancellation write
- no Live host, cancel-amend endpoint, transfer, or withdrawal path can be signed

## Deployment gate

Do not expose a cancel HTTP route, enable either Demo write flag, or deploy this branch until the durable claim, signer/client, reconciliation state machine, Durable Object RPC, and all tests are complete. Preserve the existing Preview migration tag and namespace IDs; any new Durable Object storage schema requires a reviewed migration plan.

## Current Preview implementation status

The current isolated branch implements only the safe subset below:

- A Durable Object SQLite table records one unique `PARENT_CANCEL` claim per intent, binds it to the stored exchange order ID and immutable fingerprint, and prevents replay.
- The authenticated Preview route is `POST /api/demo/execution/intents/:id/cancel`, protected by the same Google reviewer authentication and same-origin check as the other execution routes.
- The cancellation client only permits a parent order still in `live` state with `accFillSz="0"`. It requires a fresh private order lookup, exact instrument/client/exchange order IDs, isolated margin, side, price, size, and attached-algo client ID.
- OKX documentation states attached TP/SL algo orders are generated only after the parent order is fully filled. Accordingly, this no-fill cancel path requires no active algo order to exist; an unexpected algo record freezes the scope for review.
- Any partial fill is rejected from this automated cancel path and freezes the account scope for manual intervention. No automatic TP/SL cancellation or replacement order is attempted.
- The cancel request is sent at most once after the durable claim. Timeout, disconnect, malformed response, or mismatched exchange response is recorded as `UNKNOWN` and freezes the scope.
- A successful cancel response is only an acknowledgement. The client performs a separate read-only reconciliation and marks the cancellation terminal only when the parent is independently observed as `CANCELED`, `FILLED`, or `REJECTED`.

This remains a supervised, Preview-only capability. It is not an autonomous strategy runner and must not be used as evidence that the full trading agent is ready. Both Demo write flags remain disabled in the deployed Preview Worker until source provenance, billing limits, authenticated private API smoke tests, and the full release gates are resolved.
