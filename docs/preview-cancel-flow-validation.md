# Preview cancellation validation

Run the isolated checks before any Preview deployment:

```sh
npm run check
node --test test/okx-demo-execution-ledger.test.js test/okx-demo-cancellation-client.test.js test/okx-demo-execution-http-handler.test.js
```

The cancellation client tests use mocked exchange responses. They do not submit or cancel a real OKX Demo order. A separate authenticated, read-only OKX Demo smoke test and a controlled end-to-end Demo test remain mandatory release gates.

## Read-only SWAP strategy scan

The Preview Worker also exposes `GET /api/demo/strategy/scan` independently of the Demo execution gate. It reads only public OKX 5-minute closed candles and public market snapshots for BTC-USDT-SWAP and ETH-USDT-SWAP, then calculates EMA(9/21), RSI(14), ATR(14), momentum, and an indicator classification. It requires no API credentials and never sends an order.

This is a signal scanner, not an autonomous trader. Before any automated proposal or order path can be enabled, the project still needs a validated hypothetical liquidation-price model, a strategy backtest/out-of-sample evaluation, a Demo-specific autonomous risk policy and durable daily loss controls, and a cost-verified schedule. The existing execution coordinator still requires human approval; the scanner cannot approve or submit.
