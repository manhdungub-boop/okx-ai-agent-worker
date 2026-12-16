import { buildOkxLiveFuturesRiskState } from "./okx-live-risk-state.js";
const ALLOWED = new Set(["BTC-USDT-SWAP", "ETH-USDT-SWAP"]);
function fail(code) { throw new Error(code); }
function trusted(value) {
  return value && value.mode === "live" && value.readOnly === true &&
    value.source === "OKX_LIVE_PRIVATE_READ" && Array.isArray(value.data);
}
function numeric(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) fail("LEVERAGE_INFO_INVALID");
  return number;
}
function strategyMetrics(value) {
  if (!value || typeof value !== "object") fail("STRATEGY_RISK_METRICS_REQUIRED");
  for (const key of ["dailyRealizedLossUsdt", "weeklyRealizedLossUsdt", "strategyDrawdownUsdt"]) {
    if (typeof value[key] !== "number" || !Number.isFinite(value[key]) || value[key] < 0) {
      fail("STRATEGY_RISK_METRICS_INVALID");
    }
  }
  return {
    dailyRealizedLossUsdt: value.dailyRealizedLossUsdt,
    weeklyRealizedLossUsdt: value.weeklyRealizedLossUsdt,
    strategyDrawdownUsdt: value.strategyDrawdownUsdt
  };
}
function positionSignature(rows) {
  const active = rows.filter(row => row && Number(row.pos) !== 0).map(row => {
    if (!ALLOWED.has(row.instId) || row.instType !== "SWAP") fail("UNSUPPORTED_OPEN_POSITION");
    const pos = Number(row.pos);
    if (!Number.isFinite(pos)) fail("POSITION_SNAPSHOT_INVALID");
    if (!["net", "long", "short"].includes(row.posSide) || !["isolated", "cross"].includes(row.mgnMode)) {
      fail("POSITION_SNAPSHOT_INVALID");
    }
    return { instId: row.instId, posSide: row.posSide, mgnMode: row.mgnMode, ccy: row.ccy ?? "", pos };
  });
  active.sort((left, right) => (left.instId + left.posSide).localeCompare(right.instId + right.posSide));
  if (new Set(active.map(row => row.instId + "|" + row.posSide)).size !== active.length) {
    fail("DUPLICATE_POSITION_RECORD");
  }
  return JSON.stringify(active);
}
/**
 * Uses OKX's same-time account/position snapshot for equity and cross-checks
 * its position identities/sizes against the detailed positions endpoint.
 * All exchange and market reads complete before the final local clock sample,
 * so fresh market timestamps are not compared with a clock captured before I/O.
 */
export function createOkxLiveRiskStateProvider({
  mode, accountClient, publicClient, getStrategyRiskMetrics, syncEquitySnapshot,
  clock = () => Date.now(), maxMarketDataAgeMs = 30000, maxAccountSnapshotAgeMs = 5000, maxLeverage = 2
} = {}) {
  if (mode !== "live") fail("LIVE_MODE_REQUIRED");
  if (!accountClient || !["getAccountPositionRisk", "getPositions", "getAccountConfig", "getLeverageInfo", "getPendingOrders"].every(key => typeof accountClient[key] === "function")) {
    fail("LIVE_ACCOUNT_CLIENT_REQUIRED");
  }
  if (!publicClient || typeof publicClient.getInstrument !== "function" || typeof publicClient.getMarketSnapshot !== "function") {
    fail("PUBLIC_MARKET_CLIENT_REQUIRED");
  }
  if (typeof getStrategyRiskMetrics !== "function" || typeof clock !== "function") fail("STRATEGY_RISK_LEDGER_REQUIRED");
  if (!Number.isFinite(maxAccountSnapshotAgeMs) || maxAccountSnapshotAgeMs < 0) fail("INVALID_ACCOUNT_SNAPSHOT_AGE");

  return async function getRiskState() {
    const [accountPositionRisk, detailedPositions, accountConfig, pendingOrdersResult] = await Promise.all([
      accountClient.getAccountPositionRisk(),
      accountClient.getPositions(),
      accountClient.getAccountConfig(),
      accountClient.getPendingOrders()
    ]);
    if (!trusted(accountPositionRisk) || accountPositionRisk.data.length !== 1 ||
        !trusted(detailedPositions) || !trusted(accountConfig) || accountConfig.data.length !== 1 ||
        !trusted(pendingOrdersResult)) fail("UNTRUSTED_LIVE_ACCOUNT_RESPONSE");

    const snapshot = accountPositionRisk.data[0];
    const snapshotTimestamp = Number(snapshot.ts);
    if (!Number.isSafeInteger(snapshotTimestamp) || snapshotTimestamp <= 0) fail("ACCOUNT_POSITION_SNAPSHOT_STALE");
    if (!Array.isArray(snapshot.balData) || !Array.isArray(snapshot.posData)) {
      fail("OKX_LIVE_ACCOUNT_POSITION_RISK_INVALID");
    }
    if (positionSignature(snapshot.posData) !== positionSignature(detailedPositions.data)) {
      fail("ACCOUNT_POSITION_SNAPSHOT_MISMATCH");
    }

    const balance = Object.freeze({
      source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true,
      data: [{ details: snapshot.balData }]
    });
    const positions = detailedPositions;
    const active = [...new Set(positions.data.filter(row => row && Number(row.pos) !== 0).map(row => row.instId))];
    const instruments = {};
    const marketSnapshots = {};

    await Promise.all(active.map(async instId => {
      const [instrument, marketSnapshot, leverage] = await Promise.all([
        publicClient.getInstrument(instId),
        publicClient.getMarketSnapshot(instId),
        accountClient.getLeverageInfo(instId)
      ]);
      if (!leverage || !trusted(leverage) || !leverage.data.length) fail("UNTRUSTED_LEVERAGE_RESPONSE");
      const rows = positions.data.filter(row => row.instId === instId && Number(row.pos) !== 0);
      for (const position of rows) {
        const side = position.posSide === "net"
          ? (Number(position.pos) > 0 ? "long" : "short")
          : position.posSide;
        const match = leverage.data.find(row =>
          row.instId === instId && row.mgnMode === "isolated" && row.posSide === position.posSide
        );
        if (!match || numeric(match.lever) !== numeric(position.lever) || !["long", "short"].includes(side)) {
          fail("LEVERAGE_CONFIGURATION_MISMATCH");
        }
      }
      instruments[instId] = instrument;
      marketSnapshots[instId] = marketSnapshot;
    }));

    if (pendingOrdersResult.data.length >= 100) fail("LIVE_PENDING_ORDERS_PAGINATION_REQUIRED");
    const accountPositionMode = accountConfig.data[0].posMode;
    const pendingOrderSnapshots = await Promise.all(pendingOrdersResult.data.map(async row => {
      if (!row || row.instType !== "SWAP" || !ALLOWED.has(row.instId) || row.tdMode !== "isolated" ||
          !["live", "partially_filled"].includes(row.state) || !["buy", "sell"].includes(row.side)) {
        fail("LIVE_PENDING_ORDER_INVALID");
      }
      if (accountPositionMode === "net_mode" ? row.posSide !== "net" :
          accountPositionMode === "long_short_mode" ? !["long", "short"].includes(row.posSide) : true) {
        fail("LIVE_PENDING_ORDER_POSITION_MODE_MISMATCH");
      }
      const reduceOnly = row.reduceOnly === true || row.reduceOnly === "true" ? true :
        row.reduceOnly === false || row.reduceOnly === "false" ? false : fail("LIVE_PENDING_ORDER_INVALID");
      const size = Number(row.sz);
      const filled = Number(row.accFillSz ?? "0");
      const remaining = size - filled;
      if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(filled) || filled < 0 ||
          remaining < 0 || remaining > size) fail("LIVE_PENDING_ORDER_INVALID");
      if (reduceOnly) {
        return Object.freeze({
          reduceOnly: true,
          value: Object.freeze({
            instrumentId: row.instId, reduceOnly: true, notionalUsdt: 0, marginUsdt: 0,
            clientOrderId: row.clOrdId || null, orderId: row.ordId || null, state: row.state
          })
        });
      }
      if (remaining <= 0) fail("LIVE_PENDING_ORDER_INVALID");
      if (accountPositionMode === "long_short_mode" &&
          row.posSide !== (row.side === "buy" ? "long" : "short")) {
        fail("LIVE_PENDING_ORDER_POSITION_MODE_MISMATCH");
      }
      const [instrument, market] = await Promise.all([
        publicClient.getInstrument(row.instId),
        publicClient.getMarketSnapshot(row.instId)
      ]);
      if (!instrument || instrument.instrumentId !== row.instId ||
          instrument.contractType !== "linear" || instrument.settlementCurrency !== "USDT") {
        fail("LIVE_PENDING_ORDER_INSTRUMENT_UNTRUSTED");
      }
      const contractValue = Number(instrument.contractValue);
      const limitPrice = Number(row.px);
      const markPrice = Number(market?.markPrice);
      const price = Number.isFinite(limitPrice) && limitPrice > 0 ? limitPrice : markPrice;
      const leverage = Number(row.lever);
      if (!Number.isFinite(contractValue) || contractValue <= 0 || !Number.isFinite(price) ||
          price <= 0 || !Number.isFinite(leverage) || leverage <= 0 || leverage > maxLeverage) {
        fail("LIVE_PENDING_ORDER_RISK_INVALID");
      }
      return { reduceOnly: false, row, market, contractValue, price, leverage, remaining };
    }));

    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("LIVE_RISK_STATE_CLOCK_INVALID");
    if (snapshotTimestamp > now || now - snapshotTimestamp > maxAccountSnapshotAgeMs) {
      fail("ACCOUNT_POSITION_SNAPSHOT_STALE");
    }

    const openOrders = pendingOrderSnapshots.map(item => {
      if (item.reduceOnly) return item.value;
      const { row, market, contractValue, price, leverage, remaining } = item;
      if (!Number.isFinite(market?.marketDataTimestamp) || market.marketDataTimestamp > now ||
          now - market.marketDataTimestamp > maxMarketDataAgeMs) {
        fail("LIVE_PENDING_ORDER_MARKET_DATA_STALE");
      }
      const notionalUsdt = remaining * contractValue * price;
      const marginUsdt = notionalUsdt / leverage;
      if (!Number.isFinite(notionalUsdt) || notionalUsdt <= 0 ||
          !Number.isFinite(marginUsdt) || marginUsdt <= 0) fail("LIVE_PENDING_ORDER_RISK_INVALID");
      return Object.freeze({
        instrumentId: row.instId, reduceOnly: false, notionalUsdt, marginUsdt,
        clientOrderId: row.clOrdId || null, orderId: row.ordId || null, state: row.state,
        side: row.side, positionSide: row.posSide, remainingContracts: remaining, leverage
      });
    });

    const reconciled = buildOkxLiveFuturesRiskState({
      mode, balance, positions, accountConfig, instruments, marketSnapshots, now,
      maxMarketDataAgeMs, maxLeverage
    });
    // Reuse the same validated atomic OKX account snapshot for the equity ledger.
    // The hook runs after reconciliation and immediately before strategy metrics.
    if (syncEquitySnapshot !== undefined) {
      if (typeof syncEquitySnapshot !== "function") fail("LIVE_EQUITY_SNAPSHOT_SYNC_REQUIRED");
      await syncEquitySnapshot(accountPositionRisk);
    }
    const metrics = strategyMetrics(await getStrategyRiskMetrics());
    return Object.freeze({
      ...reconciled, openOrders, reconciled: true, ...metrics,
      accountSnapshotTimestamp: snapshotTimestamp
    });
  };
}
