# Live parent-order cancellation client (isolated Preview code)

## Scope
This change adds a dedicated Live cancel-only signer and client. It is not imported by the Worker entrypoint, runtime, HTTP handlers, or scheduler. No route, binding, environment secret, Cloudflare setting, deployment, or Production configuration is changed.

The signer can sign only `POST /api/v5/trade/cancel-order`. The client can submit only one cancellation request for an exact stored Live parent order. It cannot place or amend orders, cancel attached TP/SL algo orders, close positions, transfer funds, or withdraw funds. It uses the fixed `https://openapi.okx.com` origin and rejects redirects.

## Required gates
- `mode` must be `live` and the independent `cancelWriteEnabled` constructor gate must be explicitly true. The flag is not configured in Worker settings and defaults to disabled because the client cannot be constructed without it.
- A valid, active reviewer session secret and exact phrase `CANCEL <intentId>` are required for the claim and every cancellation outcome/verification RPC.
- The reviewer Durable Object must confirm the operator Kill Switch is already active. The Kill Switch remains latched; this client has no reset path.
- The stored intent must be `ACKNOWLEDGED` and match its fingerprint, instrument, client order ID, and exchange order ID.
- A trusted read-only private order lookup must return exactly one still-live parent order with zero cumulative fill, exact size/price/side/position mode, and the stored attached-algo client ID. The parent lookup completion timestamp is captured independently, before waiting for the attached-algo lookup; that original observation time is carried into the claim. The Durable Object independently enforces a five-second age limit using its server clock. Malformed or future exchange timestamps are rejected. The attached-algo lookup must be empty; only exact OKX error `51603` from that algo lookup is treated as confirmed absence. Every other algo lookup error fails closed.
- The exact request is signed before the durable one-shot claim. After a successful claim, at most one POST is sent. There is no retry on timeout, redirect, transport error, malformed response, or exchange rejection.
- Every post-claim uncertain result is recorded as `UNKNOWN` where possible, freezes the scope, and triggers read-only reconciliation. The client reports a freeze as confirmed only when the ledger explicitly returns `frozen: true` or the UNKNOWN outcome explicitly reports `scopeFrozen: true`; a failed freeze write is surfaced as unconfirmed, never as a successful freeze. If the exchange acknowledges but the ledger ACK write fails, the client still attempts an UNKNOWN event and read-only reconciliation while preserving the freeze. An acknowledged response is not treated as a completed cancellation until persisted terminal evidence matches the expected client order ID and terminal state and explicitly proves parent terminality and position reconciliation. Zero-fill `CANCELED`/`REJECTED` states with zero position notional may be verified without `protectionVerified`; any positive fill or exposure still requires independently verified protection. Missing evidence remains pending and is never reported as a successful cancellation.

## Important limitations and risks
- The exchange can fill an order between the final read-only preflight and the cancellation POST. The client does not attempt to cancel an order already observed as partially filled, but no client-side read can eliminate this exchange-side race. Any resulting fill must be reconciled and its protective OCO state independently verified; uncertainty freezes the account scope.
- This client is not a risk-reducing position exit workflow. It never closes or reduces an already-open position and never cancels attached TP/SL algos.
- Live API key permissions have not been independently verified. No live API request was made during development or tests.
- A permanent Kill Switch recovery/reset runbook and independent owner/security review remain release gates.

## Release safety
- Preview feature branch only; no Worker deployment or Cloudflare changes.
- No Live cancel flag or order-write flag has been enabled in any environment.
- Tests use mocks and local cryptographic verification only; no request was sent to OKX.
- This code is not authorization to enable live cancellation or trading. A separate review and explicit release approval are required.
