# OKX Live position-close implementation readiness audit

**Status: NOT READY — source-only signer primitive; no close execution workflow.**  
Audit date: 2026-12-13  
Audit base: `007878636f43ccfc5b706f1ca2078d7829afe836` (PR #103 head)

This is a source review and implementation gate record, not authorization to enable Live writes.

## Verified implementation state

| Capability | Observed state | Release implication |
|---|---|---|
| Dedicated close signer | `src/okx-live-position-close-signer.js` signs only fixed `POST /api/v5/trade/close-position`; no fetch or hostname selection | Primitive only; cannot submit an exchange request |
| Request validation | BTC/ETH USDT SWAP allowlist, isolated margin, long/short side, `autoCxl:false`, canonical exact body, string `clOrdId` | Does not prove the upstream position snapshot is fresh or authentic |
| Reviewer Durable Object | `src/okx-live-reviewer-durable-object.js` has reviewer-authenticated execution/cancellation RPCs; no position-close-specific reviewer RPC or private close authority was found | No reviewer-gated close claim exists |
| Execution ledger | `src/okx-live-execution-ledger.js` contains entry-submission and parent-cancellation state; no dedicated position-close operation/table/claim was found | Existing cancellation ledger must not be reused as a close ledger |
| Preflight/client | No close-specific read-only preflight client or immutable position fingerprint/recheck workflow was found in the reviewed source | No safe path from a reviewer-approved intent to a close POST |
| Reconciliation | Existing reconciliation is for entry-order lifecycle; no close-specific fill-to-position terminal verification was found | A close acknowledgement could not yet be proven to have safely flattened the exact position |
| Runtime exposure | The close signer is not wired into an HTTP route, Worker entrypoint, or client | No runtime capability is enabled by these PRs |
| Regional host | Account registration region is not verified in this audit | Do not select or hardcode a regional API host |

## Required work before a close workflow can be considered

1. **Separate reviewer capability:** authenticated RPCs for create/approve/reject/claim/outcome/verification, bound to the existing verified reviewer session. Require exact phrase `CLOSE <intentId>`; never reuse entry or cancellation authority.
2. **Dedicated one-shot close ledger:** immutable intent/fingerprint, unique operation ID, atomic claim, append-only events, terminal/UNKNOWN states, and scope freeze on ambiguous outcomes. Duplicate claims must fail.
3. **Trusted read-only preflight:** fetch account/position mode, instrument metadata, exact position, pending orders and attached TP/SL algos. Reject incomplete, stale, conflicting, cross-margin, zero-size or unsupported state.
4. **Position fingerprint and race control:** capture exact instrument, side, quantity, margin mode, timestamps, open-order set and attached-algo set; re-read immediately before the write and invalidate on any difference.
5. **Single-request client:** fixed verified regional origin and fixed close endpoint; reject redirects; after a successful durable claim permit at most one POST. No automatic retry after timeout, disconnect or ambiguous response.
6. **Close-specific reconciliation:** read-only order/fill/position checks proving fills belong to the exact intent, cumulative fills do not exceed the approved size, the exact position side is zero, no reverse position appeared, and no unexpected pending order/algo remains.
7. **Failure handling:** record UNKNOWN where possible, freeze the exact scope, reconcile read-only and require human investigation. Never send a second close POST automatically.
8. **Verification gates:** deterministic mocked tests for duplicate claims, races, partial fills, external/manual fills, stale data, active TP/SL, pending orders, timeouts, malformed responses, ledger failures, freeze failures and exactly-zero-or-one POST behavior.
9. **Independent review and operator controls:** independent security and risk review, account-region/API-permission verification, operator runbook, rollback/recovery plan and separate explicit approval. Demo validation first; no Live credential tests.

## Current PR evidence

- PR #101: Preview CI and CodeQL succeeded for the reviewed head; no independent review submission is recorded.
- PR #102: the focused timestamp-bound fix had passing CI and an APPROVED HeyDeer review.
- PR #103: Preview CI and CodeQL succeeded for head `0078786`; the HeyDeer numeric-ID finding was corrected and its outdated review thread was marked resolved. The review submission itself remains COMMENTED, not APPROVED on the corrected head.

## Non-negotiable release restrictions

- Keep `OKX_LIVE_POSITION_CLOSE_WRITES_ENABLED` absent/false.
- Keep order-write, cancel-write and position-close-write gates disabled.
- Do not add runtime/HTTP exposure, secrets, bindings, routes, DNS or Worker deployment as part of this audit.
- No real-money close, order, cancel, transfer or withdrawal.
- No Production changes and no paid services.
