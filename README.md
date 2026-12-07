# OKX AI Agent Worker

Standalone Cloudflare Worker project for the OKX AI Agent preview environment.

## Implemented preview scope

- `GET /health`: health response.
- `GET /api/status`: explicit read-only and disabled-trading flags.
- `GET /api/paper/status`: paper-only status; no orders are submitted or persisted.
- `GET /api/paper/estimate?instId=BTC-USDT&side=BUY&qty=0.01`: immediate round-trip estimate from public bid/ask, including assumed 0.1% fee and 0.05% slippage per side. These are illustrative assumptions, not your actual exchange fee tier.
- `GET /api/market/ticker?instId=BTC-USDT`: public OKX market ticker only.
- `POST /api/arbitrage/scan`: fetches public Spot best bid/ask snapshots from Binance, OKX, Bitget, Bybit, Gate.io, KuCoin and MEXC; requires an explicit fee-rate assumption for each selected venue and returns a cost-aware paper analysis when at least two quotes succeed.
- `POST /api/arbitrage/analyze`: analyzes caller-supplied normalized quotes; no network calls to exchanges.
- All non-GET methods are rejected. Unknown routes return 404.
- Unit tests use Node.js built-in test runner; no third-party runtime dependencies.

## Safety boundaries

- This repository is public. Never commit API keys, tokens, passwords, OAuth credentials, private account data, or Cloudflare secrets.
- Development and validation belong on dedicated `preview/*` branches.
- Production Worker, routes, DNS, D1 databases, and production secrets are out of scope.
- Demo execution, order writes, and live trading are hard-coded as disabled in this starter.
- Exchange adapters use fixed HTTPS public market-data endpoints and GET requests only; no API keys or authenticated private endpoints are used.
- Some venues do not return a source quote timestamp in the selected public endpoint; those quotes are marked with a local observation timestamp, not represented as exchange-timestamped data.
- Arbitrage output is indicative only and excludes real transfer/network fees, inventory constraints, latency, market impact, withdrawals and execution risk.
- Do not deploy or create Cloudflare resources until account billing visibility and free-tier cost boundaries are verified.

## Local validation

```sh
npm run check
npm test
```

GitHub Actions runs these checks only for relevant changes pushed to `preview/**` branches.

## Current status

Paper estimate, portfolio simulation, normalized cross-exchange analysis and public multi-exchange Spot quote scanning are implemented on `preview/worker-bootstrap`. The Worker is not deployed. Paper positions are not persisted. Exchange fee rates must be supplied as assumptions and are not fetched from account-specific fee tiers.
