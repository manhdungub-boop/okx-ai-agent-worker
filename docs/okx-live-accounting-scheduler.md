# OKX Live accounting scheduler

## Isolation and capability boundary

- Dedicated Cloudflare Worker: `okx-live-accounting-scheduler`.
- It has no OKX API key, secret key, passphrase, Durable Object, exchange client, order signer, or order route.
- Its only secret is a random `CRON_TOKEN`; the matching secret is bound only to the isolated Live Preview. Secret values are never logged or committed.
- The Worker has `workers.dev` and Preview URLs disabled. It exposes no public HTTP endpoint.
- Its only operation is a token-authenticated `POST` to the isolated Live Preview internal accounting endpoint.
- The active scheduler intentionally retains the verified branch Preview URL `https://preview-live-execution-runtime-v1-20261210-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev/api/internal/live/accounting/cron`. The canonical hostname is accepted by the URL allowlist but is not configured until the scheduler `CRON_TOKEN` and canonical Worker's `OKX_LIVE_ACCOUNTING_CRON_TOKEN` are proven to match through a controlled accounting-only validation. The Preview endpoint requires POST, the high-entropy bearer token, `OKX_LIVE_ACCOUNTING_CRON_ENABLED=true`, and the exact `okx-live-execution-preview-v1` scope. It calls `runOkxLiveAccountingCron`, which uses the Live GET-only signer/importer and writes only idempotent accounting records to the isolated Live ledger.
- Read-only Cloudflare settings for account `859ef7c124fc1dd9bdd0e38d70ee10c9` confirm the canonical `okx-ai-agent-preview` Worker has bindings named `OKX_LIVE_ACCOUNTING_CRON_ENABLED`, `OKX_LIVE_EXECUTION_SCOPE_ID`, and `OKX_LIVE_ACCOUNTING_CRON_TOKEN`; all were returned as secret bindings and no values were read. Binding-name presence is verified, but equality with the scheduler's `CRON_TOKEN` is not. The top-level canonical Worker configuration has no Cron trigger.
- The scheduler fails its invocation unless the Preview confirms `mode=live`, `readOnly=true`, `exchangeOrderWrites=false`, and all four PnL streams complete.

## Schedule and cost controls

- Cron: `*/30 * * * *` (every 30 minutes; Cloudflare Cron uses UTC).
- This consumes one of the five Cron Trigger slots available on Workers Free. No paid plan or paid third-party service is required.
- The existing `okx-ai-agent-preview` Worker has no Cron trigger. No Cron was attached to Production.
- Wrangler source of truth: `wrangler.live-accounting-scheduler.jsonc`; the secret is provisioned separately with `wrangler secret put CRON_TOKEN` if redeployed through Wrangler.

## Validation

- Internal Preview endpoint was invoked with the secret and returned HTTP 200, `status=OK`, `mode=live`, `readOnly=true`, `exchangeOrderWrites=false`, `completedPnlStreams=4`.
- Missing bearer token returned HTTP 404.
- The dedicated scheduler Worker has one `*/30 * * * *` schedule, one secret binding named `CRON_TOKEN`, and workers.dev/Preview URLs disabled.
- Scheduler code contains no OKX credentials or exchange order calls.

## Explicit non-goals

- This scheduler refreshes accounting only; it does not generate trading signals, create intents, approve proposals, submit/cancel orders, transfer funds, or withdraw.
- Live order routes remain disabled until the operator risk policy is explicitly approved and independent security/release gates are complete.


## Approved Preview risk policy (2026-12-10)

The operator explicitly approved these limits for isolated Preview validation only:

- Modeled loss cap per proposal: 0.25 USDT.
- Daily realized-loss stop: 1 USDT.
- Weekly realized-loss stop: 2.5 USDT.
- Maximum concurrent positions: 1.
- Instruments: BTC-USDT-SWAP and ETH-USDT-SWAP only.
- Margin mode: isolated only; leverage at most 2x.

Additional conservative constraints retained from the draft are a 25 USDT per-position notional cap, 25 USDT aggregate exposure cap, 2.5 USDT drawdown cap, limit orders only, and minimum modeled reward/risk of 1.5. These are additional guardrails, not separate operator-authorized increases to trading scope.

The approved policy document is bound only as a Preview variable. `src/okx-live-preview-risk-policy.js` validates the exact approved values and rejects any attempt to set `enabled=true`, clear `notForExecution`, widen instruments/margin/leverage, or increase the approved loss limits. The authenticated accounting status reports `riskPolicyConfigured=true`, `riskPolicyStatus=APPROVED_FOR_PREVIEW_VALIDATION`, and `riskPolicyExecutable=false` only when this validation passes. The policy is exercised by unit tests against the independent risk evaluator; it is not wired to a Live proposal HTTP route or order submit path.

This approval does not authorize order routes, Live writes, Production changes, merge, or deployment.
