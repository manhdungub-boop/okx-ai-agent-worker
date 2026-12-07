# OKX Demo strategy validation gate

## Scope

This is a research-only, read-only backtest engine for BTC-USDT-SWAP and ETH-USDT-SWAP using 5-minute closed candles. It does not approve intents, sign requests, submit orders, or enable the execution feature flags.

## Strategy under evaluation

- Long-only EMA(9/21) bullish crossover.
- RSI(14) must be between 50 and 68 at the signal close.
- Entry is the next candle open; no same-candle look-ahead.
- Stop is 1.5 ATR(14) below entry.
- Target is 3 ATR(14) above entry.
- Maximum holding period is 48 bars (4 hours).
- If stop and target are both touched in one candle, the simulator assumes the stop was hit first.
- Every round trip deducts 0.10% fee reserve plus 0.10% slippage reserve (0.20% total). This is a conservative model input, not the user's actual negotiated fee schedule.

## Out-of-sample gate

The candles are split chronologically: first 70% in-sample, last 30% out-of-sample. The out-of-sample segment must meet all configured thresholds:

- At least 30 completed trades.
- Positive average net return per trade.
- Profit factor at least 1.2.
- Maximum drawdown no greater than 5%.

A passing backtest is only a research filter. It is not evidence of future profitability and is not sufficient to enable automated trading. The result must be checked against a separate period, market regimes, actual fee rates, funding, order-book spread, limit-order fill probability, and realistic latency/slippage.

## Liquidation estimate

Proposal construction now uses OKX's published isolated USDT-margined formula with the selected public position-tier MMR, verified configured leverage, and a 0.10% fee-rate reserve. The model assumes initial margin only (not manual top-ups). Actual OKX Demo liquidation price must be compared against the estimate using a controlled, separately authorized Demo position before any automated approval is enabled.

## Release gate

- Do not use this module to submit or approve orders.
- Do not deploy this branch while source provenance and Cloudflare free-tier/billing boundaries remain unresolved.
- Keep both Demo write flags false.
- The first Demo order requires a separate explicit user confirmation after the read-only account smoke test and risk-model comparison.
