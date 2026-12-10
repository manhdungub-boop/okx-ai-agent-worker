# OKX Live execution readiness

## Safety boundary

This branch builds a Live execution foundation but deliberately does not enable real-money order submission. The runtime factory and coordinator default to `writeEnabled=false`. There is no Live submit/cancel/transfer/withdraw HTTP route. The isolated Preview uses its own Live reviewer Durable Object namespace and reviewer OAuth/session scope.

No Production Worker, route, DNS, D1, secret or live configuration was changed. No Live order or exchange write was sent.

## Implemented

- Separate durable Live execution ledger and reviewer-session-bound intent/approval flow.
- Live read-only signer/client with strict GET allowlists for account, positions, leverage, pending orders, order/algo detail, fills history and funding bills.
- Live equity baseline/snapshots and four-stream PnL import with durable cursors; incomplete streams block risk metrics.
- Live risk-state provider cross-checks account-position-risk, detailed positions, isolated leverage, public market data and pending SWAP orders. Unsupported, cross-margin or incomplete snapshots fail closed.
- Live-only SWAP limit payload with attached mark-price TP/SL, independent risk engine, proposal service, coordinator and read-only reconciler.
- Reviewer-only accounting status/sync and append-only emergency STOP latch.
- Runtime factory/coordinator `writeEnabled=false` by default.
- Dedicated Live Durable Object namespace/binding and Live secret bindings are present by name only; secret values are not read.
- Live reviewer OAuth is authenticated on the exact isolated Preview origin.
- Internal Live accounting scheduler is implemented, tested, and disabled by default.

## Verified Preview

- Stable Preview URL: `https://preview-live-execution-runtime-v1-20261210-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev`.
- Deployed scheduler commit `608fde258ed18afb40542292f47ec8a93c0066c7`; CI syntax, unit tests, Wrangler bundle dry-run and artifact upload succeeded.
- `GET /api/live/account/health`: HTTP 200, `status=OK`, `mode=live`, `readOnly=true`, `exchangeOrderWrites=false`, six balance assets, zero positions and zero risk positions.
- `GET /api/live/execution/accounting/status`: HTTP 200, `writeEnabled=false`, `orderRoutesEnabled=false`, credentials present and equity baseline recorded.
- Read-only accounting sync: HTTP 200; USDT equity baseline approximately `100.0000008967`, snapshot recorded.
- Four PnL streams complete: BTC/ETH fills and BTC/ETH funding; each imported zero rows over one page. Import completion does not imply historical trade rows exist.
- Emergency STOP endpoint rejects invalid CSRF with HTTP 403 `CSRF_TOKEN_INVALID`; STOP was not activated.
- `/api/live/order`, `/api/live/orders`, `/api/live/positions`, `/api/live/execution/submit` all return HTTP 404 `LIVE_ROUTE_NOT_ENABLED`.
- No order, cancel, transfer or withdrawal request was sent.

## Risk gates still required before any Live order

1. Define and explicitly approve the actual Live risk policy (per-trade risk, daily/weekly loss stops, leverage/notional limits, max positions and allowed instruments).
2. Confirm the OKX account registration region/private REST hostname before expanding endpoint coverage.
3. Provision a separate non-production Worker environment for scheduled accounting refresh; never schedule the Preview or production Worker.
4. Complete independent security review and rollback plan.
5. Only after all gates, separately authorize a reviewer-authenticated Live submit route; keep it disabled until then.

Keep PR Draft. No merge, Production deployment or actual trading.

## Scheduler boundary

- `runOkxLiveAccountingCron` reuses the Live accounting handler and GET-only signer/importer. It writes only idempotent accounting records to the isolated Live Durable Object and never submits or cancels orders.
- The scheduler requires `OKX_LIVE_ACCOUNTING_CRON_ENABLED=true`, the exact Preview Live execution scope and the dedicated Live reviewer Durable Object. Preview is configured with this flag `false`.
- Cloudflare Worker Previews do not receive Cron events. No Cron trigger is attached to this Preview. The scheduler code is tested; an actual schedule must be enabled only on a separately named, non-production Worker environment after its own bindings/secrets are provisioned. Do not add top-level `triggers.crons`, because that would target Production.
- Live order reconciliation remains read-only and dormant while no Live submit route exists and there are no Live order intents.

## Risk-window calendar

- The Live ledger calculates daily windows from midnight and weekly windows from Monday 00:00 in `Asia/Ho_Chi_Minh` (UTC+7).
- The Preview variable `OKX_LIVE_RISK_WINDOW_TIMEZONE` is aligned to this implemented calendar. This is calendar configuration only; no loss limits or trade permissions are set.
