# Live emergency cancellation authority (Preview code only)

## Scope
This change adds a narrowly scoped Durable Object RPC boundary for emergency cancellation claims. It does not add an HTTP route, signer, exchange network client, runtime wiring, or deployment. The RPC is therefore not an active exchange cancellation capability yet.

## Authorization contract
- A cancellation claim through the emergency RPC requires a valid, non-expired Google Live reviewer session.
- The reviewer must submit the exact confirmation phrase `CANCEL <intentId>`.
- Snapshot freshness is evaluated using the Durable Object server clock and a fixed five-second maximum; request-supplied timestamps or age limits are ignored. Cancellation outcome and verification timestamps are also server-controlled.
- The operator Kill Switch must already be active. The Kill Switch remains append-only and cannot be reset through this interface.
- A separate private cancellation capability is held only inside the Live reviewer Durable Object and Live ledger. It is not exposed through the Durable Object RPC surface.
- Cancellation outcome and terminal verification RPCs also require a valid reviewer session and the private cancellation capability.
- The existing ledger claim continues to require an exact, fresh, still-live, unfilled parent order matching the stored intent and no attached algo order. It is one-shot per intent.
- A Kill Switch continues to block all new intents and submissions. The emergency RPC cannot submit, amend, close, transfer, withdraw, or cancel attached TP/SL algo orders.

## Important limitations
This is only the authorization and ledger boundary. A separate fixed-path Live cancel signer and one-shot cancellation client are now implemented in isolated, unexposed source modules; they still require independent review before any runtime wiring or release. The only cancellation target planned for that client is an exact, unfilled entry parent order. A partially filled order, unexpected attached algo, stale/ambiguous read, or unknown exchange outcome must fail closed and remain under reconciliation. This is not a position-closing or risk-reducing exit-order workflow.

## Release safety
- Preview branch only; no Worker deployment or Cloudflare setting changes.
- No Live write flags enabled and no OKX requests sent.
- Do not merge this PR as authorization to trade. A separate cancel client, tests, review, and release gates remain required.
