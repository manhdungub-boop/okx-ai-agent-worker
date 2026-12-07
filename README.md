# OKX AI Agent Worker

Standalone Cloudflare Worker project for the OKX AI Agent preview environment.

## Implemented preview scope

- `GET /health`: health response.
- `GET /api/status`: explicit read-only and disabled-trading flags.
- `GET /api/paper/status`: paper-only status; no orders are submitted or persisted.
- `POST /api/paper/simulate`: stateless simulation of up to 100 BUY/SELL fills using supplied reference prices; returns cash, equity, realized/unrealized PnL, fees, drawdown and win rate. It stores nothing and sends no exchange orders.
- `GET /api/paper/estimate?instId=BTC-USDT&side=BUY&qty=0.01`: immediate round-trip estimate from public bid/ask, including assumed 0.1% fee and 0.05% slippage per side. These are illustrative assumptions, not your actual exchange fee tier.
- `GET /api/market/ticker?instId=BTC-USDT`: public OKX market ticker only.
- Only the dedicated `POST /api/paper/simulate` route accepts POST; all other non-GET methods are rejected. Unknown routes return 404.
- Unit tests use Node.js built-in test runner; no third-party runtime dependencies.

### Example simulation request

```http
POST /api/paper/simulate
Content-Type: application/json

{
  "initialCash": 10000,
  "trades": [
    { "side": "BUY", "qty": 1, "price": 100 },
    { "side": "SELL", "qty": 1, "price": 110 }
  ]
}
```

The simulator accepts up to 100 sequential spot-long BUY/SELL fills, rejects sells above the held quantity, enforces a maximum exposure percentage, and returns a stateless portfolio snapshot. It does not fetch live prices for this endpoint; prices are supplied by the caller.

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

Paper estimate and stateless portfolio simulation are implemented on `preview/worker-bootstrap`. The fee/slippage assumptions are illustrative, no positions or trade history are persisted, and the Worker is not deployed.
