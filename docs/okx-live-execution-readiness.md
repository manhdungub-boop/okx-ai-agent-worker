# OKX Live Execution Readiness — Architecture Gate

Status: **NOT APPROVED FOR REAL-MONEY ORDERS**

This document records the isolated Live implementation state. It does not authorize trading or Production deployment.

## Current safety boundary

- Work branch: `preview/live-execution-runtime-v1-20261210`.
- Review: PR #34 remains Draft and stacked on the separate read-only Preview diagnostics PR.
- The new branch has **not** been deployed to Cloudflare Preview. The successful Live account read-only smoke test belongs to the earlier diagnostic Preview revision, not this new runtime branch. The accounting status/sync routes are committed but not yet live on any Preview host.
- No Live order, cancellation, transfer or withdrawal request has been submitted.
- No Production Worker, route, DNS, D1, secret or configuration has been changed.
- `writeEnabled` defaults to `false` in the Live runtime factory and coordinator. The one-shot Live order client is not wired to any HTTP route.

## Implemented on the isolated branch

1. **Separate durable Live execution ledger**
   - Independent `okx_live_execution_*` SQLite tables.
   - Reviewer-session-bound intent creation, approval and rejection.
   - Immutable order fingerprints, one-time atomic submission claims and append-only audit events.
   - Ambiguous `UNKNOWN` outcomes freeze the account scope; the claim path refuses further submissions while frozen.

2. **Live read-only account and order transport**
   - Dedicated Live read-only signer/client; no Demo simulated-trading header.
   - Strict GET allowlist for account config, balance, positions, account-position-risk, isolated leverage, order detail, algo-order detail, pending SWAP orders, fills history and three-month bills archive.
   - Instrument and query constraints are limited to BTC-USDT-SWAP and ETH-USDT-SWAP.

3. **Accounting and risk state**
   - USDT equity baseline and timestamped equity snapshots.
   - Four independent PnL history streams: BTC/ETH fills and BTC/ETH funding bills.
   - Bounded pagination and durable cursors; an incomplete stream remains incomplete and blocks risk metrics.
   - Live risk state cross-checks the atomic account-position-risk snapshot against detailed positions, account mode, isolated leverage, public market data and all pending SWAP orders. Non-reduce-only pending orders contribute remaining notional and margin; unsupported, cross-margin or unpaginated full-page states fail closed.
   - The risk engine requires complete, fresh Live realized-loss and drawdown metrics.

4. **Proposal and execution orchestration**
   - Live-only SWAP limit payload builder with attached mark-price TP/SL.
   - Independent Live risk evaluator and isolated liquidation estimate.
   - Reviewer-bound proposal/approval flow, read-only reconciler and one-shot order client.
   - Runtime assembly exposes sync, risk, proposal, approval and reconciliation functions. The Worker now wires only reviewer-authenticated `GET /api/live/execution/accounting/status` and CSRF-protected `POST /api/live/execution/accounting/sync`; both are accounting-only. There is no Live submit/order route.
   - Live writes require an explicit `writeEnabled=true`, an explicit policy, a Live signer and signer authority; the default is disabled.

5. **Validation evidence**
   - Local Node test matrix: **163 passed, 0 failed** across 21 Live-focused test files.
   - Includes SQLite ledger state transitions, reviewer RPC, PnL/equity gates, GET allowlists, pending-order exposure and margin checks, ambiguous POST outcome handling, reconciliation, risk state and coordinator default-off behavior.
   - This is local mocked validation, not a new Cloudflare Preview deployment or an exchange write test.

## Remaining release blockers

- Deploy this exact branch to an isolated Cloudflare Preview and verify reviewer-only accounting status/sync and emergency STOP routes/bindings; do not change Production.
- Run the new Live fills/funding importer against the intended Live account and prove all four streams complete, plus a valid USDT equity baseline and fresh risk metrics.
- Confirm the OKX account's registration region before using private REST hostnames. The current client is limited to Global hosts (`openapi.okx.com`, `www.okx.com`); do not try alternate regions with private credentials.
- Obtain an operator-approved risk policy and explicit calendar boundaries for daily/weekly loss windows. `EXAMPLE_LIVE_FUTURES_POLICY` is a test fixture only and must never be used as an operating policy.
- A persistent reviewer-authenticated emergency STOP is now implemented: `POST /api/live/execution/kill-switch/activate` requires the reviewer session cookie, same-origin and CSRF token, then re-verifies the session inside the Live Durable Object. Its SQLite latch is append-only, survives restart/reconciliation, blocks new intents and has no HTTP disable endpoint. Scheduling/monitoring for PnL refresh and reconciliation remains outstanding.
- Reviewer-only accounting and emergency STOP routes are implemented in this branch; verify them on the isolated Preview. Keep the Live submit route disabled until a separate explicit authorization.
- Complete independent security review, targeted CI and rollback planning. Keep PR #34 Draft; do not merge or deploy Production.

## Earlier verified read-only Preview

On the earlier diagnostic Preview revision, the authenticated Live account health endpoint returned HTTP 200 with `mode=live`, `readOnly=true`, and `exchangeOrderWrites=false`. Live credentials with `x-simulated-trading: 0` succeeded; Demo credentials with `x-simulated-trading: 1` succeeded; using the Live credentials with the Demo header was rejected as expected. The order, orders and positions HTTP routes remained `LIVE_ROUTE_NOT_ENABLED` at that time. These results do not certify the newer runtime branch.

## Acceptance checklist

- [x] Separate Live ledger and reviewer-bound approval RPC.
- [x] Live-only read-only signer/client and constrained order-detail/history GETs.
- [x] Live PnL/equity accounting gates and risk-state builder.
- [x] Live proposal, coordinator, runtime assembly and read-only reconciler modules.
- [x] Local Live-focused test matrix passes (140/140).
- [ ] New runtime branch deployed to isolated Preview and read-only smoke-tested.
- [ ] Four Live PnL streams and USDT equity baseline verified against OKX.
- [ ] Operator-approved risk policy and daily/weekly time boundaries.
- [ ] Persistent kill switch, scheduler and monitoring verified.
- [ ] Verify reviewer-authenticated accounting-only Preview routes; any future order-write route requires a separate explicit authorization.
- [ ] Independent security review, CI and rollback plan.
