import { buildOkxDemoFuturesRiskState } from "./okx-demo-risk-state.js";

const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
function fail(code){throw new Error(code);}
function trusted(value){return value&&value.mode==="demo"&&value.readOnly===true&&value.source==="OKX_DEMO_PRIVATE_REST"&&Array.isArray(value.data);}
function positionSignature(rows){
 const active=rows.filter(row=>row&&Number(row.pos)!==0).map(row=>{
  if(!ALLOWED.has(row.instId)||row.instType!=="SWAP")fail("UNSUPPORTED_OPEN_POSITION");
  const pos=Number(row.pos);
  if(!Number.isFinite(pos)||!["net","long","short"].includes(row.posSide)||
      !["isolated","cross"].includes(row.mgnMode))fail("POSITION_SNAPSHOT_INVALID");
  return {instId:row.instId,posSide:row.posSide,mgnMode:row.mgnMode,ccy:row.ccy??"",pos};
 });
 active.sort((a,b)=>(a.instId+a.posSide).localeCompare(b.instId+b.posSide));
 if(new Set(active.map(x=>x.instId+"|"+x.posSide)).size!==active.length)fail("DUPLICATE_POSITION_RECORD");
 return JSON.stringify(active);
}
function numeric(value){
 const result=Number(value);
 if(!Number.isFinite(result)||result<=0)fail("LEVERAGE_INFO_INVALID");
 return result;
}

/**
 * Read-only account/position snapshot for order reconciliation only.
 * It intentionally omits strategy-loss metrics so it cannot be accepted by
 * the Risk Engine as a complete risk decision.
 */
export function createOkxDemoPositionSnapshotProvider({
 mode,accountClient,publicClient,clock=()=>Date.now(),
 maxMarketDataAgeMs=30000,maxAccountSnapshotAgeMs=5000,maxLeverage=2
}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!accountClient||!["getAccountPositionRisk","getPositions","getAccountConfig","getLeverageInfo"].every(k=>typeof accountClient[k]==="function"))fail("DEMO_ACCOUNT_CLIENT_REQUIRED");
 if(!publicClient||!["getInstrument","getMarketSnapshot"].every(k=>typeof publicClient[k]==="function"))fail("PUBLIC_MARKET_CLIENT_REQUIRED");
 if(typeof clock!=="function"||!Number.isSafeInteger(maxAccountSnapshotAgeMs)||maxAccountSnapshotAgeMs<1||
    !Number.isSafeInteger(maxMarketDataAgeMs)||maxMarketDataAgeMs<1||
    !Number.isFinite(maxLeverage)||maxLeverage<1)fail("INVALID_POSITION_SNAPSHOT_CONFIGURATION");
 return async function getPositionSnapshot(){
  const [accountPositionRisk,detailedPositions,accountConfig]=await Promise.all([
   accountClient.getAccountPositionRisk(),accountClient.getPositions(),accountClient.getAccountConfig()
  ]);
  if(!trusted(accountPositionRisk)||accountPositionRisk.data.length!==1||
      !trusted(detailedPositions)||!trusted(accountConfig)||accountConfig.data.length!==1) {
   fail("UNTRUSTED_DEMO_ACCOUNT_RESPONSE");
  }
  const snapshot=accountPositionRisk.data[0],now=clock(),snapshotTimestamp=Number(snapshot.ts);
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(snapshotTimestamp)||snapshotTimestamp<=0||
      snapshotTimestamp>now||now-snapshotTimestamp>maxAccountSnapshotAgeMs)fail("ACCOUNT_POSITION_SNAPSHOT_STALE");
  if(!Array.isArray(snapshot.balData)||!Array.isArray(snapshot.posData)||
      positionSignature(snapshot.posData)!==positionSignature(detailedPositions.data)) {
   fail("ACCOUNT_POSITION_SNAPSHOT_MISMATCH");
  }
  const active=[...new Set(detailedPositions.data.filter(row=>row&&Number(row.pos)!==0).map(row=>row.instId))];
  const instruments={},marketSnapshots={};
  await Promise.all(active.map(async instId=>{
   const [instrument,marketSnapshot,leverage]=await Promise.all([
    publicClient.getInstrument(instId),publicClient.getMarketSnapshot(instId),accountClient.getLeverageInfo(instId)
   ]);
   if(!instrument||instrument.instrumentId!==instId||!marketSnapshot||
       marketSnapshot.source!=="OKX_PUBLIC_REST"||marketSnapshot.authenticated!==false||
       marketSnapshot.instrumentId!==instId||!trusted(leverage)||!leverage.data.length) {
    fail("UNTRUSTED_POSITION_MARKET_CONTEXT");
   }
   const rows=detailedPositions.data.filter(row=>row.instId===instId&&Number(row.pos)!==0);
   for(const pos of rows){
    const match=leverage.data.find(row=>row.instId===instId&&row.mgnMode==="isolated"&&row.posSide===pos.posSide);
    if(!match||numeric(match.lever)!==numeric(pos.lever))fail("LEVERAGE_CONFIGURATION_MISMATCH");
   }
   instruments[instId]=instrument;
   marketSnapshots[instId]=marketSnapshot;
  }));
  const balance=Object.freeze({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{details:snapshot.balData}]});
  const state=buildOkxDemoFuturesRiskState({
   mode,balance,positions:detailedPositions,accountConfig,instruments,marketSnapshots,
   now,maxMarketDataAgeMs,maxLeverage
  });
  return Object.freeze({
   ...state,accountSnapshotTimestamp:snapshotTimestamp,
   purpose:"RECONCILIATION_ONLY",riskEngineEligible:false
  });
 };
}
