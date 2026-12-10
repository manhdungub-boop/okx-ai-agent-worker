# OKX Live Execution Readiness â Architecture Gate

Status: **NOT IMPLEMENTED / NOT APPROVED FOR LIVE ORDERS**

This document is a design boundary for a future, separately reviewed Live implementation. It does not enable trading, create credentials, or authorize any exchange write.

## Current verified boundary

The current execution graph is Demo-only:
- Runtime factory requires `OKX_DEMO_MODE=demo`.
- Demo order and cancellation signers require Demo mode and the simulated-trading header.
- Demo execution client validates `x-simulated-trading: 1` before the only order POST.
- Credentials are selected exclusively from `OKX_DEMO_API_KEY`, `OKX_DEMO_SECRET_KEY`, and `OKX_DEMO_PASSPHRASE`.
- Current Wrangler Preview variables keep both execution and order-write flags false.

Do not convert this graph to Live by changing a mode flag, removing the simulated-trading header, or swapping credentials. That would break the safety invariants and is not an acceptable migration.

## Preview reviewer authentication

The Live reviewer flow keeps its own allowlist, Durable Object ledger, OAuth transaction cookie, session cookie and CSRF cookie. It may use a complete dedicated Live Google OAuth client pair when configured; otherwise it reuses the existing Preview Google OAuth client pair. Reusing the OAuth client does **not** share Demo reviewer sessions or ledgers.

The Live callback URI for this isolated branch Preview is:

`https://preview-diagnose-strategy-scan-20261210-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/auth/google/live/callback`

This URI must be registered as an authorized redirect URI on the existing Preview Google OAuth client. No separate `GOOGLE_LIVE_OAUTH_CLIENT_ID` or `GOOGLE_LIVE_OAUTH_CLIENT_SECRET` is required when the shared client fallback is used.

The current isolated Preview deployment exposes bindings for the shared Google OAuth pair, the Live reviewer subject allowlist, and all three Live OKX secret names (`OKX_LIVE_API_KEY`, `OKX_LIVE_SECRET_KEY`, `OKX_LIVE_PASSPHRASE`). Cloudflare returns only the secret binding types, not their values, so this confirms that the bindings exist but does not prove the credentials are correct. The authenticated Live read-only smoke test remains pending.

## Required architecture

Implement Live as a separate module graph. Do not share a signer or credential selector between Demo and Live.

1. **Explicit opt-in, fail closed**
   - New independent configuration namespace: `OKX_LIVE_MODE`, `OKX_LIVE_EXECUTION_ENABLED`, `OKX_LIVE_ORDER_WRITES_ENABLED`.
   - All defaults false; missing, malformed, or contradictory values fail closed.
   - Live runtime must reject Demo credentials and Demo scope IDs; Demo runtime must never read Live secrets.
   - No Live variables or secrets are added to Production. Live credentials remain confined to the isolated Preview environment and must never be copied into Production by this PR.

2. **Credential isolation**
   - Dedicated secret bindings: `OKX_LIVE_API_KEY`, `OKX_LIVE_SECRET_KEY`, `OKX_LIVE_PASSPHRASE`.
   - For initial Live account verification, grant Read only. Add Trade only after the Live runtime, risk policy, approval and operational controls pass review and the owner explicitly authorizes it. Never grant Withdraw/Transfer.
   - Never log, return, persist, or copy credentials. No secret values in Git, PR text, tests, or chat.
   - Separate Live account-scope identifier and durable ledger namespace.

3. **Independent Live signing and transport**
   - Dedicated Live signer with a strict allowlist of method, path, content type, and canonical request body.
   - Live requests must omit the Demo simulated-trading header; Demo requests must continue requiring it.
   - Reject redirects outside an explicit OKX host allowlist, bound response bytes, enforce abortable timeouts, and treat any uncertain POST outcome as UNKNOWN.
   - The current read-only transport uses OKX Global hosts (`openapi.okx.com` and `www.okx.com`). OKX requires regional hosts for some account-registration regions (US/AU: `us.okx.com`; EEA: `eea.okx.com`). Do not try multiple regions with private credentials; select the host only after confirming the account's registration region.
   - No automatic retry of an order POST after timeout, disconnect, malformed response, or ambiguous exchange response.

4. **Risk and instrument controls**
   - Fresh authenticated account configuration, balance, positions, leverage, instrument metadata, and market snapshot before proposal and immediately before submission.
   - Start with isolated margin, an explicit instrument allowlist, a low notional cap, a leverage cap, max concurrent positions, daily loss limit, drawdown limit, and stale-data rejection.
   - Validate tick size, lot size, minimum size, contract value, position mode, reduce-only/close semantics, and attached protective stop parameters against live exchange metadata.
   - Kill switch blocks new submissions immediately; cancellation/close actions remain separately permissioned and reconciled.

5. **Human approval and durable state**
   - Reviewer identity must be authenticated and bound to the exact account scope, instrument, side, size, leverage, price bounds, stop-loss, take-profit, and expiry.
   - Approval is one-time, short-lived, fingerprint-bound, and atomically claimed in a dedicated Live Durable Object ledger.
   - Append-only audit events; idempotent client order IDs; one submission claim per approved intent.
   - UNKNOWN freezes further submissions for the affected intent/account scope until read-only exchange reconciliation proves the outcome.

6. **Read-only validation before any write**
   - Live credentials are introduced only in an isolated Preview environment after the code and tests are reviewed.
   - First test authentication, account config, balance, positions, instrument metadata, and market data with order writes disabled.
   - Verify account identity, permissions, position mode, margin mode, clock skew, rate limits, and reconciliation.
   - Run deterministic unit/contract tests with mocked exchange responses, including timeouts and ambiguous outcomes.
   - No real-money order is sent during smoke tests.

7. **Release gates**
   - Independent code/security review and passing targeted CI.
   - Preview read-only smoke test passes against the intended Live account.
   - Risk limits, approval gate, ledger, kill switch, and reconciliation are demonstrated.
   - A separately reviewed, explicitly approved minimal-size test order is a later stageânot part of setup or smoke testing.
   - Production deployment requires a separate release decision and rollback plan. This PR remains Draft and must not be merged as a Live release.

## Current blockers

- A separate Live reviewer ledger, Live read-only account handler and constrained Live order signer exist, but the Live order signer is not wired to an HTTP execution route; no complete Live execution runtime or cancellation/reconciliation path is enabled.
- The three Live secret bindings are present in the current isolated Preview deployment, but their values cannot be inspected through Cloudflare metadata. The read-only smoke test must confirm whether the credentials, passphrase, signing and account-region endpoint are valid.
- No independent Live risk policy or reviewer approval flow has been validated.
- Therefore the system is **not ready to place real-money orders**.

## Acceptance checklist

- [ ] Separate Live runtime and signer; Demo invariants unchanged
- [ ] Live secrets isolated to a dedicated Preview environment
- [ ] Live read-only account smoke test passes
- [ ] Live risk policy and instrument filters tested
- [ ] Approval, idempotency, UNKNOWN freeze, and reconciliation tests pass
- [ ] Kill switch and operational rollback verified
- [ ] Independent review completed
- [ ] Explicit release approval recorded
