const round = (value) => Number(value.toFixed(8));
const finitePositive = (value) => Number.isFinite(value) && value > 0;

export function simulatePaperPortfolio(input, costs = {}) {
  const feeRate = costs.feeRate ?? 0.001;
  const slippageRate = costs.slippageRate ?? 0.0005;
  const { initialCash, trades, maxExposurePct = 100 } = input ?? {};

  if (!finitePositive(initialCash) || initialCash > 1_000_000_000) throw new Error("INVALID_INITIAL_CASH");
  if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate >= 1) throw new Error("INVALID_FEE_RATE");
  if (!Number.isFinite(slippageRate) || slippageRate < 0 || slippageRate >= 1) throw new Error("INVALID_SLIPPAGE_RATE");
  if (!Array.isArray(trades) || trades.length < 1 || trades.length > 100) throw new Error("TRADES_MUST_CONTAIN_1_TO_100_ITEMS");
  if (!Number.isFinite(maxExposurePct) || maxExposurePct <= 0 || maxExposurePct > 100) throw new Error("INVALID_MAX_EXPOSURE_PERCENT");

  let cash = initialCash;
  let positionQty = 0;
  let averageCost = 0;
  let feesPaid = 0;
  let realizedNetPnl = 0;
  let wins = 0;
  let losses = 0;
  let peakEquity = initialCash;
  let maxDrawdown = 0;
  let lastPrice = null;

  for (const [index, trade] of trades.entries()) {
    const side = String(trade?.side ?? "").toUpperCase();
    const quantity = Number(trade?.qty);
    const referencePrice = Number(trade?.price);
    if ((side !== "BUY" && side !== "SELL") || !finitePositive(quantity) || quantity > 1_000_000 || !finitePositive(referencePrice) || referencePrice > 1_000_000_000_000) {
      throw new Error(`INVALID_TRADE_AT_INDEX_${index}`);
    }

    const fillPrice = referencePrice * (side === "BUY" ? 1 + slippageRate : 1 - slippageRate);
    const notional = fillPrice * quantity;
    const fee = notional * feeRate;
    if (!Number.isFinite(fillPrice) || !Number.isFinite(notional) || !Number.isFinite(fee)) {
      throw new Error(`TRADE_VALUE_OUT_OF_RANGE_AT_INDEX_${index}`);
    }

    if (side === "BUY") {
      const currentExposure = positionQty * referencePrice;
      const maxExposure = initialCash * maxExposurePct / 100;
      if (currentExposure + notional > maxExposure + 1e-8) throw new Error("MAX_EXPOSURE_EXCEEDED");
      if (notional + fee > cash + 1e-8) throw new Error("INSUFFICIENT_PAPER_CASH");
      averageCost = (averageCost * positionQty + notional + fee) / (positionQty + quantity);
      positionQty += quantity;
      cash -= notional + fee;
    } else {
      if (quantity > positionQty + 1e-8) throw new Error("SELL_EXCEEDS_PAPER_POSITION");
      const netProceeds = notional - fee;
      const closedPnl = netProceeds - averageCost * quantity;
      realizedNetPnl += closedPnl;
      if (closedPnl > 0) wins += 1;
      else if (closedPnl < 0) losses += 1;
      cash += netProceeds;
      positionQty -= quantity;
      if (positionQty < 1e-8) {
        positionQty = 0;
        averageCost = 0;
      }
    }

    feesPaid += fee;
    lastPrice = referencePrice;
    const equity = cash + positionQty * referencePrice;
    peakEquity = Math.max(peakEquity, equity);
    maxDrawdown = Math.max(maxDrawdown, peakEquity - equity);
  }

  const markPrice = input.markPrice === undefined ? lastPrice : Number(input.markPrice);
  if (!finitePositive(markPrice) || markPrice > 1_000_000_000_000) throw new Error("INVALID_MARK_PRICE");
  const marketValue = positionQty * markPrice;
  const equity = cash + marketValue;
  peakEquity = Math.max(peakEquity, equity);
  maxDrawdown = Math.max(maxDrawdown, peakEquity - equity);
  const netPnl = equity - initialCash;
  const closedEvents = wins + losses;

  return {
    mode: "paper",
    simulatedOnly: true,
    ordersSubmitted: false,
    statePersisted: false,
    initialCash: round(initialCash),
    cash: round(cash),
    position: {
      side: positionQty > 0 ? "LONG" : "FLAT",
      quantity: round(positionQty),
      averageCost: positionQty > 0 ? round(averageCost) : 0,
      markPrice: round(markPrice),
      marketValue: round(marketValue),
      unrealizedPnl: round(positionQty * (markPrice - averageCost))
    },
    equity: round(equity),
    netPnl: round(netPnl),
    returnPct: round(netPnl / initialCash * 100),
    realizedNetPnl: round(realizedNetPnl),
    feesPaid: round(feesPaid),
    maxDrawdown: round(maxDrawdown),
    maxDrawdownPct: round(peakEquity > 0 ? maxDrawdown / peakEquity * 100 : 0),
    closedEvents,
    wins,
    losses,
    winRatePct: closedEvents > 0 ? round(wins / closedEvents * 100) : 0,
    assumptions: { feeRatePerSide: feeRate, slippageRatePerSide: slippageRate, maxExposurePct },
    disclaimer: "Stateless paper simulation only. No exchange order is submitted and no trade history or position is persisted."
  };
}
