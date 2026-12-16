# OKX Live accounting scheduler

## Isolation and capability boundary

- Dedicated Cloudflare Worker: `okx-live-accounting-scheduler`.
- It has no OKX API key, secret key, passphrase, Durable Object, exchange client, order signer, or order route.
- Its only secret is a random `CRON_TOKEN`; the matching secret is bound only to the isolated Live Preview. Secret values are never logged or committed.
- The Worker has `workers.dev` and Preview URLs disabled. It exposes no public HTTP endpoint.
- Its only operation is a token-authenticated `POST` to the pinned Live Preview internal accounting endpoint.
- The Preview endpoint requires POST, the high-entropy bearer token, `OKX_LIVE_ACCOUNTING_CRON_ENABLED=true`, and the exact `okx-live-execution-preview-v1` scope. It calls `runOkxLiveAccountingCron`, which uses the Live GET-only signer/importer and writes only idempotent accounting records to the isolated Live ledger.
- `wrangler.jsonc` sets `OKX_LIVE_ACCOUNTING_CRON_ENABLED=true` only under `previews.vars`; the top-level Worker configuration has no Cron trigger. The `OKX_LIVE_ACCOUNTING_CRON_TOKEN` value is stored as a Cloudflare Preview secret and is intentionally absent from Git.
- The scheduler fails its invocation unless the Preview confirms `mode=live`, `readOnly=true`, `exchangeOrderWrites=false`, and all four PnL streams complete.

## Schedule and cost controls

- Intended Cron: `*/2 * * * *` (every 2 minutes; Cloudflare Cron uses UTC). The Wrangler source declares this schedule, but a runtime check on 2026-12-16 found no installed Cron Trigger on `okx-live-accounting-scheduler`, `okx-ai-agent-preview`, or `okx-ai-agent-live-monitor-sandbox`. Do not describe the scheduler as active until the trigger is installed and verified in Cloudflare.
- This would consume one of the five Cron Trigger slots available on Workers Free. The two-minute cadence would be 720 scheduled invocations per day; it remains within the Workers Free daily request allowance under normal operation. No paid plan or paid third-party service is required.
- The Live risk ledger rejects PnL streams older than five minutes (`maxPnlAgeMs=300000`). A two-minute cadence would leave a three-minute margin for scheduling and execution delays. If repeated failures let a stream exceed the five-minute freshness limit, risk metrics fail closed; stale PnL is never accepted.
- The shared Preview Worker has no local Cron trigger. The dedicated external scheduler is the intended accounting refresh mechanism; it is separate from the monitor Cron flag. No Cron was attached to Production.
- Wrangler source of truth: `wrangler.live-accounting-scheduler.jsonc`; the secret is provisioned separately with `wrangler secret put CRON_TOKEN` if redeployed through Wrangler.

## Validation

- Historical manual validation (date not represented in the current runtime snapshot) recorded an authenticated Preview endpoint response of HTTP 200, `status=OK`, `mode=live`, `readOnly=true`, `exchangeOrderWrites=false`, and `completedPnlStreams=4`. This proves only that a manual authenticated invocation succeeded at that time; it does not prove scheduled invocations are running now.
- Historical validation recorded a missing bearer token returning HTTP 404.
- Current runtime evidence (read-only Cloudflare inspection, 2026-12-16): the dedicated scheduler Worker exists and has a `scheduled` handler plus a `CRON_TOKEN` secret binding, but its actual Cron Trigger list is empty. The shared Preview and monitor sandbox Cron Trigger lists are also empty. Therefore no automated accounting refresh is currently scheduled. The `*/2 * * * *` value is only the intended Wrangler declaration, not an installed trigger.
- The same read-only inspection found the deployed scheduler's `PREVIEW_URL` binding still points to the dated Preview hostname `preview-live-execution-runtime-v1-20261210-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev`, while the checked-in Wrangler source points to the stable shared Preview hostname. This is unresolved deployment/configuration drift. No request was sent to either endpoint, and no secret value was read. The scheduler is not considered validated for activation: first confirm the intended Preview target is reachable, verify its exact execution scope and read-only behavior, and verify scheduler/Preview bearer-token parity without exposing either value.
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
