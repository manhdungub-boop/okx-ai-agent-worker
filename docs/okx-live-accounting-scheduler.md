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
