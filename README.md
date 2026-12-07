# OKX AI Agent Worker

Standalone Cloudflare Worker project for the OKX AI Agent preview environment. This project is scoped exclusively to OKX.

## Implemented preview scope

- `GET /health`: health response.
- `GET /api/status`: explicit read-only and disabled-trading flags.
- `GET /api/paper/status`: paper-only status; no orders are submitted or persisted.
- `GET /api/paper/estimate?instId=BTC-USDT&side=BUY&qty=0.01`: immediate round-trip estimate from OKX public bid/ask, including illustrative 0.1% fee and 0.05% slippage per side. These are assumptions, not the account's actual fee tier.
- `GET /api/market/ticker?instId=BTC-USDT`: public OKX Spot ticker.
- `GET /api/market/orderbook?instId=BTC-USDT&sz=20`: public OKX Spot order book, best bid/ask, spread, depth and imbalance. Rejects stale, malformed or crossed books.
- `GET /api/signal?instId=BTC-USDT&bar=5m&limit=100`: indicator-only signal analysis from confirmed OKX Spot candles using EMA9/EMA21, RSI14, ATR14 and short-term momentum. Rejects stale data and never submits orders.
- `POST /api/paper/simulate`: in-memory portfolio simulation; no persistent positions or submitted orders.
- No other exchange adapters or cross-exchange arbitrage endpoints are included.
- All exchange market-data requests use fixed HTTPS OKX public endpoints and GET only. No API key or private account endpoint is used.
- Unit tests use Node.js built-in test runner; no third-party runtime dependencies.

## Safety boundaries

- This repository is public. Never commit API keys, tokens, passwords, OAuth credentials, private account data, or Cloudflare secrets.
- Development and validation belong on dedicated `preview/*` branches.
- Production Worker, routes, DNS, D1 databases, and production secrets are out of scope.
- Demo execution, order writes, and live trading remain disabled.
- Paper estimates use illustrative fee/slippage assumptions; verify actual account fee tier before using estimates for decisions.
- Do not deploy or create Cloudflare resources until account billing visibility and free-tier cost boundaries are verified.

## Local validation

```sh
npm run check
npm test
```

GitHub Actions runs these checks only for relevant changes pushed to `preview/**` branches.

## Current status

OKX-only public Spot ticker and order-book analysis, paper estimates and in-memory portfolio simulation are implemented on `preview/worker-bootstrap`. The Worker is not deployed. Paper positions are not persisted. No Demo or Live orders are enabled.
