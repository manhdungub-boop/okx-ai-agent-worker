import { createOkxDemoExecutionProposal } from "./okx-demo-execution-proposal-service.js";
import { DEFAULT_FUTURES_POLICY } from "./futures-risk-engine.js";
import { createOkxDemoStrategyScanner } from "./okx-demo-strategy-scanner.js";

function fail(code) { throw new Error(code); }
const ALLOWED = new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);

function makeId(cryptoProvider,prefix="") {
  const uuid=cryptoProvider?.randomUUID?.();
  if(typeof uuid!=="string"||!uuid) fail("SECURE_RANDOM_UNAVAILABLE");
  return prefix+uuid.replaceAll("-","").slice(0,32);
}

/**
 * Internal orchestration only. This factory exposes no HTTP route and does not
 * bypass OIDC approval, the durable one-time claim, the fixed signer, or the
 * read-only reconciler. A trusted Worker handler must authenticate callers.
 */
export function createOkxDemoExecutionCoordinator({
  mode,accountScopeId,getRiskState,publicClient,getLeverageInfo,ledger,approvalGate,
  executionClient,reconciler,strategyScanner,strategyBacktestProvider,policy=DEFAULT_FUTURES_POLICY,cryptoProvider=globalThis.crypto,
  clock=()=>Date.now(),approvalTtlMs=60000,maxSnapshotAgeMs=5000
}={}) {
  if(mode!=="demo") fail("DEMO_MODE_REQUIRED");
  if(typeof accountScopeId!=="string"||!accountScopeId.trim()||
      typeof getRiskState!=="function"||!publicClient||
      !["getInstrument","getMarketSnapshot","getPositionTiers"].every(k=>typeof publicClient[k]==="function")||
      typeof getLeverageInfo!=="function"||
      !ledger||typeof ledger.createIntent!=="function"||
      !approvalGate||typeof approvalGate.approve!=="function"||typeof approvalGate.reject!=="function"||
      !executionClient||typeof executionClient.submitApprovedIntent!=="function"||
      !reconciler||typeof reconciler.reconcileIntent!=="function"||
      !strategyScanner||typeof strategyScanner.scanInstrument!=="function"||
      !strategyBacktestProvider||typeof strategyBacktestProvider.runInstrument!=="function"||
      typeof clock!=="function"||!Number.isSafeInteger(approvalTtlMs)||approvalTtlMs<1000||
      !Number.isSafeInteger(maxSnapshotAgeMs)||maxSnapshotAgeMs<1||
      !cryptoProvider?.randomUUID) fail("INVALID_DEMO_EXECUTION_COORDINATOR");

  async function propose(input={}) {
    const proposal=input.proposal;
    if(!proposal||typeof proposal!=="object"||!ALLOWED.has(proposal.instrumentId)) fail("INVALID_PROPOSAL");
    const [instrument,marketSnapshot,riskState,positionTiers,leverageResult]=await Promise.all([
      publicClient.getInstrument(proposal.instrumentId),
      publicClient.getMarketSnapshot(proposal.instrumentId),
      getRiskState(),
      publicClient.getPositionTiers(proposal.instrumentId),
      getLeverageInfo(proposal.instrumentId)
    ]);
    const now=clock();
    if(!Number.isSafeInteger(now)||now<=0) fail("INVALID_COORDINATOR_CLOCK");
    if(!marketSnapshot||marketSnapshot.source!=="OKX_PUBLIC_REST"||
        marketSnapshot.authenticated!==false||marketSnapshot.instrumentId!==proposal.instrumentId||
        !Number.isFinite(marketSnapshot.markPrice)||marketSnapshot.markPrice<=0||
        !Number.isSafeInteger(marketSnapshot.marketDataTimestamp)||
        marketSnapshot.marketDataTimestamp>now||
        now-marketSnapshot.marketDataTimestamp>policy.maxMarketDataAgeMs) {
      fail("FRESH_PUBLIC_MARKET_SNAPSHOT_REQUIRED");
    }
    const [strategyResult,backtestResult]=await Promise.all([
      strategyScanner.scanInstrument(proposal.instrumentId),
      strategyBacktestProvider.runInstrument(proposal.instrumentId)
    ]);
    const strategySignal=strategyResult && strategyResult.signal;
    const candleTimestamp=strategySignal && strategySignal.candle && strategySignal.candle.timestamp;
    const candleAgeAfterClose=Number.isSafeInteger(candleTimestamp)?now-(candleTimestamp+300000):Infinity;
    if(proposal.direction!=="long"||!strategyResult||strategyResult.instrumentId!==proposal.instrumentId||
        !strategySignal||strategySignal.instrument!==proposal.instrumentId||
        strategySignal.strategy!=="EMA_CROSS_LONG_V1"||strategySignal.signal!=="BULLISH_SETUP"||
        strategySignal.readOnly!==true||strategySignal.ordersSubmitted!==false||
        !strategySignal.candle||strategySignal.candle.closed!==true||
        !Number.isSafeInteger(candleTimestamp)||candleTimestamp>now||candleAgeAfterClose<0||candleAgeAfterClose>300000||
        !strategyResult.market||!Number.isSafeInteger(strategyResult.market.marketDataTimestamp)||
        strategyResult.market.marketDataTimestamp>now||now-strategyResult.market.marketDataTimestamp>policy.maxMarketDataAgeMs) {
      fail("STRATEGY_SIGNAL_GATE_NOT_PASSED");
    }
    const oos=backtestResult && backtestResult.outOfSample;
    if(!backtestResult||backtestResult.mode!=="demo"||backtestResult.source!=="OKX_PUBLIC_CLOSED_CANDLE_BACKTEST"||
        backtestResult.readOnly!==true||backtestResult.ordersSubmitted!==false||
        backtestResult.strategy!=="EMA_CROSS_LONG_V1"||backtestResult.instrumentId!==proposal.instrumentId||
        backtestResult.lastCandleTimestamp!==candleTimestamp||
        backtestResult.eligibleForDemoProposal!==true||!backtestResult.gate||backtestResult.gate.passed!==true||
        !oos||oos.tradeCount<30||oos.expectancyPct<=0||oos.profitFactor<1.2||oos.maxDrawdownPct>5) {
      fail("STRATEGY_BACKTEST_GATE_NOT_PASSED");
    }
    if(!positionTiers||positionTiers.mode!=="demo"||positionTiers.readOnly!==true||
        positionTiers.source!=="OKX_PUBLIC_REST"||positionTiers.authenticated!==false||
        positionTiers.instrumentId!==proposal.instrumentId||positionTiers.tdMode!=="isolated"||
        !Array.isArray(positionTiers.data)||!positionTiers.data.length) fail("TRUSTED_POSITION_TIERS_REQUIRED");
    if(!leverageResult||leverageResult.mode!=="demo"||leverageResult.readOnly!==true||
        leverageResult.source!=="OKX_DEMO_PRIVATE_REST"||!Array.isArray(leverageResult.data)) {
      fail("TRUSTED_ISOLATED_LEVERAGE_REQUIRED");
    }
    const expectedPosSide=riskState.positionMode==="net_mode"?"net":
      riskState.positionMode==="long_short_mode"?proposal.direction:null;
    if(!expectedPosSide) fail("UNSUPPORTED_POSITION_MODE");
    const leverageRows=leverageResult.data.filter(row=>row&&row.instId===proposal.instrumentId&&
      row.mgnMode==="isolated"&&row.posSide===expectedPosSide);
    if(leverageRows.length!==1||typeof leverageRows[0].lever!=="string"||
        !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(leverageRows[0].lever)||
        Number(leverageRows[0].lever)!==proposal.leverage) {
      fail("APPROVED_LEVERAGE_MISMATCH");
    }
    const intentId=makeId(cryptoProvider,"demo-");
    const clientOrderId=makeId(cryptoProvider);
    let algoClientOrderId=makeId(cryptoProvider);
    if(algoClientOrderId===clientOrderId) algoClientOrderId=makeId(cryptoProvider);
    const approvedInput={
      ...proposal,
      markPrice:String(marketSnapshot.markPrice),
      marketDataTimestamp:marketSnapshot.marketDataTimestamp,
      clientOrderId,
      attachAlgoClientOrderId:algoClientOrderId
    };
    return createOkxDemoExecutionProposal({
      mode:"demo",intentId,accountScopeId,proposal:approvedInput,
      instrument,positionTiers,riskState,ledger,policy,now,
      expiresAt:now+approvalTtlMs,maxSnapshotAgeMs
    });
  }

  async function approve(input) { return approvalGate.approve(input); }
  async function reject(input) { return approvalGate.reject(input); }
  async function submitApproved(input={}) {
    if(typeof input.intentId!=="string"||!input.intentId.trim()||
        typeof input.fingerprint!=="string"||! /^[a-f0-9]{64}$/.test(input.fingerprint)) {
      fail("INVALID_SUBMISSION_REQUEST");
    }
    return executionClient.submitApprovedIntent(input);
  }
  async function reconcile(intentId) { return reconciler.reconcileIntent(intentId); }

  return Object.freeze({
    mode:"demo",
    propose,approve,reject,submitApproved,reconcile
  });
}
