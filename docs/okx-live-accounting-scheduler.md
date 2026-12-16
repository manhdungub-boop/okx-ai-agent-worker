# OKX Live accounting scheduler

## Isolation and capability boundary

- Dedicated Cloudflare Worker: \`okx-live-accounting-scheduler\`.
- It has no OKX API key, secret key, passphrase, Durable Object, exchange client, order signer, or order route.
- Its only secret is a random \`CRON_TOKEN\`; the matching secret is bound only to the isolated Live Preview. Secret values are never logged or committed.
- The Worker has \`workers.dev\` and Preview URLs disabled. It exposes no public HTTP endpoint.
- Its only operation is a token-authenticated \`POST\` to the pinned Live Preview internal accounting endpoint.
- The Preview endpoint requires POST, the high-entropy bearer token, \`OKX_LIVE_ACCOUNTING_CRON_ENABLED=true\`, and the exact \`okx-live-execution-preview-v1\` scope. It calls \`runOkxLiveAccountingCron\`, which uses the Live GET-only signer/importer and writes only idempotent accounting records to the isolated Live ledger.
- \`wrangler.jsonc\` sets \`OKX_LIVE_ACCOUNTING_CRON_ENABLED=true\` only under \`previews.vars\`; the top-level Worker configuration has no Cron trigger. The \`OKX_LIVE_ACCOUNTING_CRON_TOKEN\` value is stored as a Cloudflare Preview secret and is intentionally absent from Git.
- The scheduler fails its invocation unless the Preview confirms \`mode=live\`, \`readOnly=true\`, \`exchangeOrderWrites=false\`, and all four PnL streams complete.

## Schedule and cost controls

- Installed Cron: \`*/2 * * * *\` (every 2 minutes; Cloudflare Cron uses UTC). Cloudflare's scheduled-invocation analytics confirm that the dedicated \`okx-live-accounting-scheduler\` is receiving scheduled events. This establishes that the trigger is installed, but does not establish that accounting refreshes are succeeding.
- The two-minute cadence is 720 scheduled invocations per day and uses one of the five Cron Trigger slots available on Workers Free. No paid plan or paid third-party service is required.
- The Live risk ledger rejects PnL streams older than five minutes (\`maxPnlAgeMs=300000\`). A two-minute cadence leaves a three-minute margin for scheduling and execution delays. If repeated failures let a stream exceed the five-minute freshness limit, risk metrics fail closed; stale PnL is never accepted.
- The shared Preview Worker has no local Cron trigger. The dedicated scheduler is the intended accounting refresh mechanism; it is separate from the monitor Cron flag. No Cron was attached to Production.
- Wrangler source of truth: \`wrangler.live-accounting-scheduler.jsonc\`; the secret is provisioned separately with \`wrangler secret put CRON_TOKEN\` if redeployed through Wrangler.

## Validation

- Historical manual validation recorded an authenticated Preview endpoint response of HTTP 200, \`status=OK\`, \`mode=live\`, \`readOnly=true\`, \`exchangeOrderWrites=false\`, and \`completedPnlStreams=4\`. This proves only that a manual authenticated invocation succeeded at that time; it does not prove scheduled invocations are succeeding.
- Historical validation recorded a missing bearer token returning HTTP 404.
- Current runtime evidence (read-only Cloudflare Workers Observability, 2026-12-16): 11 scheduled invocations were observed from \`2026-12-16T23:00:02Z\` through \`2026-12-16T23:20:02Z\`, at the expected two-minute cadence. Each emitted \`LIVE_ACCOUNTING_CRON_RESPONSE_INVALID\` and ended with an exception while parsing the Preview response as JSON. The trigger is installed and firing, but no successful scheduled accounting refresh has been demonstrated. The current deployed version does not log the upstream HTTP status or Content-Type, so the exact response type/status and underlying cause remain unconfirmed.
- Current deployed scheduler settings show a \`PREVIEW_URL\` binding to the stable shared Preview workers.dev endpoint, and the Preview Worker has an \`OKX_LIVE_ACCOUNTING_CRON_TOKEN\` secret binding plus \`OKX_LIVE_ACCOUNTING_CRON_ENABLED=true\`. The scheduler has a separate \`CRON_TOKEN\` secret binding. Binding names are visible, but secret values are not read; token parity has not been verified. An unauthenticated GET is not a valid reachability test for this authenticated POST endpoint and does not establish the root cause of the scheduled exception.
- PR #150 proposes replacing the public URL hop with a private Cloudflare service binding and adding sanitized runtime failure logging for a safe error code, upstream HTTP status and Content-Type only. It must never log bearer tokens, response bodies, or raw exception text. That change is not deployed yet. Once approved for isolated Preview, inspect only sanitized metadata, verify token parity without exposing either value, and observe multiple successful scheduled accounting refreshes before declaring the accounting loop healthy.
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

The approved policy document is bound only as a Preview variable. \`src/okx-live-preview-risk-policy.js\` validates the exact approved values and rejects any attempt to set \`enabled=true\`, clear \`notForExecution\`, widen instruments/margin/leverage, or increase the approved loss limits. The authenticated accounting status reports \`riskPolicyConfigured=true\`, \`riskPolicyStatus=APPROVED_FOR_PREVIEW_VALIDATION\`, and \`riskPolicyExecutable=false\` only when this validation passes. The policy is exercised by unit tests against the independent risk evaluator; it is not wired to a Live proposal HTTP route or order submit path.

This approval does not authorize order routes, Live writes, Production changes, merge, or deployment.
