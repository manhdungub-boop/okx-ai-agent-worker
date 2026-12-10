# OKX Live execution readiness

## Safety boundary

This branch builds a Live execution foundation but deliberately does not enable real-money order submission. The runtime factory and coordinator default to `writeEnabled=false`. There is no Live submit/cancel/transfer/withdraw HTTP route. The isolated Preview uses its own Live reviewer Durable Object namespace and reviewer OAuth/session scope.

No Production Worker, route, DNS, D1, secret or live configuration was changed. No Live order or exchange write was sent.

## Implemented

- Separate durable Live execution ledger and reviewer-session-bound intent/approval flow.
- Live read-only signer/client with strict GET allowlists for account, positions, leverage, pending orders, order/algo detail, fills history and three-month funding bills archive.
- Live equity baseline/snapshots and four-stream PnL import with durable cursors; incomplete streams block risk metrics.
- Live risk-state provider cross-checks account-position-risk, detailed positions, isolated leverage, public market data and pending SWAP orders. Unsupported, cross-margin or incomplete snapshots fail closed.
- Live-only SWAP limit payload with attached mark-price TP/SL, independent risk engine, proposal service, coordinator and read-only reconciler.
- Reviewer-only `GET /api/live/execution/accounting/status`, CSRF-protected `POST /api/live/execution/accounting/sync`, and reviewer/CSRF/session-cookie-protected `POST /api/live/execution/kill-switch/activate`. STOP is append-only and cannot be cleared over HTTP.
- Runtime factory/coordinator `writeEnabled=false` by default.
- Dedicated Live Durable Object namespace/binding and Live secret bindings are present by name only; secret values are not read.
- Live reviewer OAuth is configured on the exact isolated Preview origin.

## Verified Preview

- Stable Preview URL: `https://preview-live-execution-runtime-v1-20261210-okx-ai-agent-preview.okx-ai-agent-preview.workers.dev`.
- Current validated commit: `583fdea0458797dd69cfe98011060a109639288e` (the next scheduler commit remains to be CI-validated and deployed).
- `GET /api/live/account/health`: HTTP 200, `status=OK`, `mode=live`, `readOnly=true`, `exchangeOrderWrites=false`, six balance assets, zero positions and zero risk positions.
- `GET /api/live/execution/accounting/status`: HTTP 200, `writeEnabled=false`, `orderRoutesEnabled=false`, credentials present and equity baseline recorded.
- Read-only accounting sync: HTTP 200; USDT equity baseline approximately `100.0000008967`, snapshot recorded.
- Four PnL streams complete: BTC/ETH fills and BTC/ETH funding; each currently imported zero rows over one page. Import completion does not imply historical trade rows exist.
- Emergency STOP endpoint rejects invalid CSRF with HTTP 403 `CSRF_TOKEN_INVALID`; STOP was not activated.
- `/api/live/order`, `/api/live/orders`, `/api/live/positions`, `/api/live/execution/submit` all return HTTP 404 `LIVE_ROUTE_NOT_ENABLED`.
- Exact commit `583fdea0458797dd69cfe98011060a109639288e` CI passed, including syntax, tests, Wrangler bundle dry-run and artifact upload.

## Risk gates still required before any Live order

1. Define and explicitly approve the actual Live risk policy (per-trade risk, daily/weekly loss stops, leverage/notional limits, max positions and allowed instruments).
2. Set and verify the risk-window timezone and daily/weekly reset boundaries.
3. Confirm the OKX account registration region/private REST hostname before expanding endpoint coverage.
4. Add scheduled PnL refresh and reconciliation monitoring with fail-closed stale-data behavior.
5. Complete independent security review and rollback plan.
6. Only after all gates, separately authorize a reviewer-authenticated Live submit route; keep it disabled until then.

Keep PR Draft. No merge, Production deployment or actual trading.

### Scheduled accounting refresh implementation (Preview branch)
- Added `runOkxLiveAccountingCron` as an internal-only scheduled handler. It is disabled by default and requires `OKX_LIVE_ACCOUNTING_CRON_ENABLED=true`, the exact isolated Live execution scope and the dedicated Live reviewer ledger.
- When enabled, it reuses the existing reviewer accounting handler and its GET-only Live signer/importer; writes are limited to idempotent equity/PnL records in the isolated Live Durable Object.
- The Worker scheduled handler records concise health status and never logs credentials or account payloads.
- **Cloudflare Worker Previews do not receive Cron events.** Therefore no Cron trigger is attached to this Preview. Scheduler code is covered by tests; an actual schedule must be enabled only on a separately named, non-production Worker environment after its separate bindings/secrets are provisioned. Do not add top-level `triggers.crons`, because that would target Production.
- Live order reconciliation remains dormant while no Live submit route exists and there are no Live order intents; the reconciler is read-only and has no order-write path.
