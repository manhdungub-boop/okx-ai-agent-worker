# OKX AI Agent Worker

Standalone Cloudflare Worker project for the OKX AI Agent preview environment.

## Implemented preview scope

- `GET /health`: health response.
- `GET /api/status`: explicit read-only and disabled-trading flags.
- `GET /api/paper/status`: paper-only status; no orders are submitted or persisted.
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

Source scaffold and focused tests are committed to `preview/worker-bootstrap`. GitHub Actions run #2 passed syntax validation and all 7 unit tests on the worker-code commit. This is not deployed.
