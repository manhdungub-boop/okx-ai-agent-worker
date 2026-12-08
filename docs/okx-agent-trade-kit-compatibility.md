# OKX Open-Source Trading Engine Compatibility Assessment

Assessment date: 2026-12-09

## Decision

Do **not** vendor either upstream trading runtime into the Cloudflare Worker.

Use `okx/agent-trade-kit` as a reference for OKX REST v5 request semantics and, after a narrow audit, selectively port only runtime-neutral validation/indicator logic where it is demonstrably better than the existing implementation. Keep the Worker as the sole authority for credentials, account scope, risk gates, approval, signing, idempotency, and exchange writes.

Treat Freqtrade as an optional, separately hosted research/backtest runner. It is not a Cloudflare Worker dependency and must not receive production or Demo write credentials during the first integration stage.

## Sources inspected

- OKX Agent Trade Kit: https://github.com/okx/agent-trade-kit
  - Default branch inspected: `github-main`
  - Root package version: `1.5.2`; Node.js >=18; pnpm workspaces.
  - Core package depends on `undici`, `smol-toml`, and `yauzl`.
  - REST client imports `undici`, uses Node process facilities, and supports proxy dispatch.
  - MCP server transport is stdio JSON-RPC; CLI and auth helper use local process/configuration facilities.
  - MIT license.
  - Architecture documents HMAC-SHA256 signing and the Demo `x-simulated-trading: 1` header.
- Freqtrade: https://github.com/freqtrade/freqtrade
  - Default branch inspected: `develop`.
  - Python 3.12+ application using CCXT, pandas, persistence, backtesting, dry-run, and optional FreqAI.
  - README lists OKX for Spot and Futures; exchange-specific configuration still requires separate validation.
  - GPL-3.0 license.

## Target Worker inspected

Target branch: `preview/okx-demo-reviewer-backtest-20261208`

Relevant existing components:
- `src/okx-demo-webcrypto-signer.js`: Worker-compatible WebCrypto signing.
- `src/okx-demo-worker-account-client.js`: bounded read-only private account client.
- `src/okx-public-swap-client.js`: public SWAP market data.
- `src/okx-demo-strategy-scanner.js` and `src/okx-demo-strategy-scan.js`: current indicator/scan path.
- `src/okx-demo-history-candle-loader.js` and `src/okx-demo-strategy-backtest.js`: bounded historical-candle loading and local backtest.
- `src/okx-demo-execution-coordinator.js`, `src/okx-demo-execution-ledger.js`, and related execution modules: approval, durable state, and guarded execution boundaries.
- `wrangler.jsonc`: Preview Worker target and existing Durable Object bindings. Both Demo execution flags are explicitly `false`.

The repository package is private, ESM, and declares Node.js >=22 for local checks. The deployed Worker entrypoint uses the Cloudflare Workers runtime, not a general Node process.

## Compatibility matrix

| Candidate | Useful capability | Runtime fit | Decision |
|---|---|---|---|
| OKX Agent Trade Kit core | REST v5 request patterns, signing, rate limiting, instrument tools | Partial: Node APIs, `undici`, process/auth helpers | Reuse as reference; port only isolated pure logic |
| OKX Agent Trade Kit MCP/CLI | AI tool surface and command-line operations | No: stdio MCP and local CLI are not the Worker HTTP entrypoint | Do not embed in Worker |
| Freqtrade | OKX Spot/Futures via CCXT, dry-run, backtesting, FreqAI | No: standalone Python service with pandas/CCXT and persistent runtime | Optional isolated research runner only |
| Existing Worker engine | OAuth reviewer gate, Durable Object ledger, WebCrypto, risk and approval boundary | Native fit | Keep authoritative |

## Integration boundaries

1. Keep OKX credentials only in Cloudflare Preview secrets; never put credentials in Git, test fixtures, reports, or an external research service.
2. Keep `OKX_DEMO_EXECUTION_ENABLED=false` and `OKX_DEMO_ORDER_WRITES_ENABLED=false`.
3. Do not add upstream order-placement, cancel, amend, transfer, withdrawal, or account-mutation tools to the Worker.
4. Do not let an external engine call OKX directly. Any future strategy output must be treated as an untrusted proposal and revalidated by the existing Worker risk and approval pipeline.
5. Normalize instrument IDs, contract type, bar size, candle closure, timestamp, tick/lot size, contract value, margin mode, and position mode at the Worker boundary. In particular, do not mix Spot IDs such as `BTC-USDT` with SWAP IDs such as `BTC-USDT-SWAP`.
6. Preserve the existing bounded request budget and 429 cooldown behavior. No parallel market-data polling or uncontrolled retries.
7. No new npm/Python runtime dependency is approved by this assessment.

## Implementation sequence

### Stage A — safe in-Worker compatibility
- Add a narrow adapter contract around the existing public market and historical-candle clients.
- Reuse existing WebCrypto signing and account client; do not transplant Node-only signing/client code.
- Add contract tests for exact instrument IDs, product type, timeframe, closed-candle filtering, stale data, rate-limit handling, and Demo header isolation.
- Compare any candidate pure indicator function against the current scanner/backtest with deterministic fixtures before replacing anything.

### Stage B — external research runner (optional, not part of Worker deployment)
- Evaluate Freqtrade only in a separate free/local environment with synthetic or public historical data first.
- Pin the exact version and dependencies; review GPL-3.0 obligations before copying or distributing any code.
- Keep exchange credentials absent; use dry-run/backtest only.
- Exchange strategy outputs with the Worker through a narrow signed/validated data contract, never direct order access.

### Stage C — Demo readiness (separate approval gate)
- Resolve current strategy/backtest instrument and data validation failures.
- Verify reviewer OAuth and read-only Demo account health.
- Produce reproducible out-of-sample evidence and test paper-trading lifecycle.
- Review all order, cancellation, partial-fill, TP/SL, reconciliation, and kill-switch paths.
- Only then request a separately approved bounded Demo order-write test. This assessment does not authorize it.

## Known limitations and unresolved checks

- This is a source-level compatibility review, not a runtime build or exchange test.
- No upstream code has been copied into the application.
- No external Python service has been provisioned.
- No live OKX API call, Demo order, or cancellation was sent.
- Cloudflare billing/free-tier boundary and actual Preview deployment provenance remain independent release gates.
- Backtest results are not evidence of future profitability.

## Validation expected for the next code change

- `npm run check`
- Focused Node tests for the adapter and instrument/candle validation.
- `npm test`
- Wrangler Preview `--dry-run` only.
- Confirm both Demo write flags remain false in checked-in Preview config.
- No Production deployment, merge, DNS, D1, secrets, binding, namespace, or Cron changes.


## Preview implementation follow-up — 2026-12-09

A source review against the official OKX v5 Market Data contract found that the previous backtest loader requested the first 300 recent 5m candles from `/market/candles`, then switched immediately to `/market/history-candles`. The history endpoint is intended for older history (the OKX guide describes it as data older than two days), while 300 five-minute bars span only about 25 hours. That endpoint switch could leave a time gap and cause the backtest's strict contiguous-bar validation to fail.

The Preview branch now:
- Uses `GET /api/v5/market/candles` for both pages, passing the oldest timestamp as the `after` cursor for the older page.
- Validates that every cursor-page timestamp is strictly older than its cursor, then sorts and deduplicates closed candles before backtesting.
- Keeps the 300-row per-request limit, two-page bounded budget for this endpoint, and the 500-candle minimum.
- Adds tests for cursor construction, cursor monotonicity, malformed cursors, the authenticated runtime path, and no-write behavior.
- Adds safe diagnostic mapping for bounded public market-data errors without exposing raw exception text.

Official reference: https://www.okx.com/docs-v5/en/ (Market Data — Get Candlesticks and Get Candlesticks History).

This is a code-level compatibility correction. CI and synthetic fixtures do not prove that the deployed Preview Worker can reach OKX from its runtime; a live, read-only Preview smoke test remains outstanding.
