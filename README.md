# OKX AI Agent Worker

Standalone Cloudflare Worker project for the OKX AI Agent preview environment.

## Implemented preview scope

- `GET /health`: health response.
- `GET /api/status`: explicit read-only and disabled-trading flags.
- `GET /api/paper/status`: paper-only status; no orders are submitted or persisted.
- `GET /api/paper/estimate?instId=BTC-USDT&side=BUY&qty=0.01`: immediate round-trip estimate from public bid/ask, including assumed 0.1% fee and 0.05% slippage per side. These are illustrative assumptions, not your actual exchange fee tier.
- `GET /api/market/ticker?instId=BTC-USDT`: public OKX market ticker only.
- All non-GET methods are rejected. Unknown routes return 404.
- Unit tests use Node.js built-in test runner; no third-party runtime dependencies.

## Safety boundaries

- This repository is public. Never commit API keys, tokens, passwords, OAuth credentials, private account data, or Cloudflare secrets.
- Development and validation belong on dedicated `preview/*` branches.
- Production Worker, routes, DNS, D1 databases, and production secrets are out of scope.
- Demo execution, order writes, and live trading are hard-coded as disabled in this starter.
- No authenticated private OKX endpoints are implemented.
- Do not deploy or create Cloudflare resources until account billing visibility and free-tier cost boundaries are verified.

## Local validation

```sh
npm run check
npm test
```

GitHub Actions runs these checks only for relevant changes pushed to `preview/**` branches.

## Current status

Paper estimate endpoint is implemented on `preview/worker-bootstrap`. The fee/slippage assumptions are illustrative, positions are not persisted, and the Worker is not deployed. The latest CI run is the source of truth for test status.
