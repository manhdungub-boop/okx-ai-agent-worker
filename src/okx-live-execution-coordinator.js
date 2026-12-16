import { createOkxLiveExecutionProposal } from "./okx-live-execution-proposal-service.js";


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
export function createOkxLiveExecutionCoordinator({
  mode,accountScopeId,getRiskState,publicClient,getLeverageInfo,ledger,approvalGate,
  executionClient,reconciler,policy,writeEnabled=false,cryptoProvider=globalThis.crypto,
  clock=()=>Date.now(),approvalTtlMs=60000,maxSnapshotAgeMs=5000
}={}) {
  if(mode!=="live") fail("LIVE_MODE_REQUIRED");
  if(typeof accountScopeId!=="string"||!accountScopeId.trim()||
      typeof getRiskState!=="function"||!publicClient||
      !["getInstrument","getMarketSnapshot","getPositionTiers"].every(k=>typeof publicClient[k]==="function")||
      typeof getLeverageInfo!=="function"||!policy||
      !ledger||typeof ledger.createIntent!=="function"||typeof ledger.getFreeze!=="function"||
      !approvalGate||typeof approvalGate.approve!=="function"||typeof approvalGate.reject!=="function"||
      (writeEnabled===true && (!executionClient||typeof executionClient.submitApprovedIntent!=="function"))||
      !reconciler||typeof reconciler.reconcileIntent!=="function"||
      typeof clock!=="function"||typeof writeEnabled!=="boolean"||!Number.isSafeInteger(approvalTtlMs)||approvalTtlMs<1000||
      !Number.isSafeInteger(maxSnapshotAgeMs)||maxSnapshotAgeMs<1||
      !cryptoProvider?.randomUUID) fail("INVALID_LIVE_EXECUTION_COORDINATOR");

  async function propose(input={}) {
    const proposal=input.proposal;
    if(!proposal||typeof proposal!=="object"||!ALLOWED.has(proposal.instrumentId)) fail("INVALID_PROPOSAL");
    const [instrument,marketSnapshot,riskState,positionTiersRaw,leverageResult]=await Promise.all([
      publicClient.getInstrument(proposal.instrumentId),
      publicClient.getMarketSnapshot(proposal.instrumentId),
      getRiskState(),
      publicClient.getPositionTiers(proposal.instrumentId),
      getLeverageInfo(proposal.instrumentId)
    ]);
    const positionTiers={...positionTiersRaw,mode:"live",readOnly:true};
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
    if(!positionTiers||positionTiers.mode!=="live"||positionTiers.readOnly!==true||
        positionTiers.source!=="OKX_PUBLIC_REST"||positionTiers.authenticated!==false||
        positionTiers.instrumentId!==proposal.instrumentId||positionTiers.tdMode!=="isolated"||
        !Array.isArray(positionTiers.data)||!positionTiers.data.length) fail("TRUSTED_POSITION_TIERS_REQUIRED");
    if(!leverageResult||leverageResult.mode!=="live"||leverageResult.readOnly!==true||
        leverageResult.source!=="OKX_LIVE_PRIVATE_READ"||!Array.isArray(leverageResult.data)) {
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
    const intentId=makeId(cryptoProvider,"live-");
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
    return createOkxLiveExecutionProposal({
      mode:"live",intentId,accountScopeId,proposal:approvedInput,sessionSecret:input.sessionSecret,
      instrument,positionTiers,riskState,ledger,policy,now,
      expiresAt:now+approvalTtlMs,maxSnapshotAgeMs
    });
  }

  async function approve(input) { return approvalGate.approve(input); }
  async function reject(input) { return approvalGate.reject(input); }
  async function submitApproved(input={}) {
    if(writeEnabled!==true) fail("LIVE_ORDER_WRITES_DISABLED");
    const freeze=await ledger.getFreeze();
    if(!freeze || freeze.frozen!==false) fail("LIVE_ACCOUNT_FROZEN");
    if(typeof input.intentId!=="string"||!input.intentId.trim()||
        typeof input.fingerprint!=="string"||! /^[a-f0-9]{64}$/.test(input.fingerprint)) {
      fail("INVALID_SUBMISSION_REQUEST");
    }
    return executionClient.submitApprovedIntent(input);
  }
  async function reconcile(intentId) { return reconciler.reconcileIntent(intentId); }

  return Object.freeze({
    mode:"live",writeEnabled,
    propose,approve,reject,submitApproved,reconcile
  });
}
