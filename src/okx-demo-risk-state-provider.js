import { buildOkxDemoFuturesRiskState } from "./okx-demo-risk-state.js";
const ALLOWED=new Set(["BTC-USDT-SWAP","ETH-USDT-SWAP"]);
function fail(c){throw new Error(c);}
function trusted(x){return x&&x.mode==="demo"&&x.readOnly===true&&x.source==="OKX_DEMO_PRIVATE_REST"&&Array.isArray(x.data);}
function numeric(v){const n=Number(v);if(!Number.isFinite(n)||n<=0)fail("LEVERAGE_INFO_INVALID");return n;}
function strategyMetrics(x){
 if(!x||typeof x!=="object")fail("STRATEGY_RISK_METRICS_REQUIRED");
 for(const k of ["dailyRealizedLossUsdt","weeklyRealizedLossUsdt","strategyDrawdownUsdt"]){
  if(typeof x[k]!=="number"||!Number.isFinite(x[k])||x[k]<0)fail("STRATEGY_RISK_METRICS_INVALID");
 }
 return {dailyRealizedLossUsdt:x.dailyRealizedLossUsdt,weeklyRealizedLossUsdt:x.weeklyRealizedLossUsdt,strategyDrawdownUsdt:x.strategyDrawdownUsdt};
}
function positionSignature(rows){
 const active=rows.filter(row=>row&&Number(row.pos)!==0).map(row=>{
  if(!ALLOWED.has(row.instId)||row.instType!=="SWAP")fail("UNSUPPORTED_OPEN_POSITION");
  const pos=Number(row.pos);if(!Number.isFinite(pos))fail("POSITION_SNAPSHOT_INVALID");
  if(!["net","long","short"].includes(row.posSide)||!["isolated","cross"].includes(row.mgnMode))fail("POSITION_SNAPSHOT_INVALID");
  return {instId:row.instId,posSide:row.posSide,mgnMode:row.mgnMode,ccy:row.ccy??"",pos};
 });
 active.sort((a,b)=>(a.instId+a.posSide).localeCompare(b.instId+b.posSide));
 if(new Set(active.map(x=>x.instId+"|"+x.posSide)).size!==active.length)fail("DUPLICATE_POSITION_RECORD");
 return JSON.stringify(active);
}
/**
 * Uses OKX's same-time account/position snapshot for equity and cross-checks
 * its position identities/sizes against the detailed positions endpoint.
 * The detailed endpoint supplies margin, entry, mark and liquidation fields.
 */
export function createOkxDemoRiskStateProvider({mode,accountClient,publicClient,getStrategyRiskMetrics,clock=()=>Date.now(),maxMarketDataAgeMs=30000,maxAccountSnapshotAgeMs=5000,maxLeverage=2}={}){
 if(mode!=="demo")fail("DEMO_MODE_REQUIRED");
 if(!accountClient||!["getAccountPositionRisk","getPositions","getAccountConfig","getLeverageInfo"].every(k=>typeof accountClient[k]==="function"))fail("DEMO_ACCOUNT_CLIENT_REQUIRED");
 if(!publicClient||typeof publicClient.getInstrument!=="function"||typeof publicClient.getMarketSnapshot!=="function")fail("PUBLIC_MARKET_CLIENT_REQUIRED");
 if(typeof getStrategyRiskMetrics!=="function"||typeof clock!=="function")fail("STRATEGY_RISK_LEDGER_REQUIRED");
 if(!Number.isFinite(maxAccountSnapshotAgeMs)||maxAccountSnapshotAgeMs<0)fail("INVALID_ACCOUNT_SNAPSHOT_AGE");
 return async function getRiskState(){
  const [accountPositionRisk,detailedPositions,accountConfig]=await Promise.all([accountClient.getAccountPositionRisk(),accountClient.getPositions(),accountClient.getAccountConfig()]);
  if(!trusted(accountPositionRisk)||accountPositionRisk.data.length!==1||!trusted(detailedPositions)||!trusted(accountConfig)||accountConfig.data.length!==1)fail("UNTRUSTED_DEMO_ACCOUNT_RESPONSE");
  const snapshot=accountPositionRisk.data[0],now=clock(),snapshotTimestamp=Number(snapshot.ts);
  if(!Number.isFinite(now)||!Number.isSafeInteger(snapshotTimestamp)||snapshotTimestamp<=0||snapshotTimestamp>now||now-snapshotTimestamp>maxAccountSnapshotAgeMs)fail("ACCOUNT_POSITION_SNAPSHOT_STALE");
  if(!Array.isArray(snapshot.balData)||!Array.isArray(snapshot.posData))fail("OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID");
  if(positionSignature(snapshot.posData)!==positionSignature(detailedPositions.data))fail("ACCOUNT_POSITION_SNAPSHOT_MISMATCH");
  const balance=Object.freeze({source:"OKX_DEMO_PRIVATE_REST",mode:"demo",readOnly:true,data:[{details:snapshot.balData}]});
  const positions=detailedPositions;
  const active=[...new Set(positions.data.filter(row=>row&&Number(row.pos)!==0).map(row=>row.instId))];
  const instruments={},marketSnapshots={};
  await Promise.all(active.map(async instId=>{
   const [instrument,marketSnapshot,leverage]=await Promise.all([
    publicClient.getInstrument(instId),publicClient.getMarketSnapshot(instId),accountClient.getLeverageInfo(instId)
   ]);
   if(!leverage||!trusted(leverage)||!leverage.data.length)fail("UNTRUSTED_LEVERAGE_RESPONSE");
   const rows=positions.data.filter(row=>row.instId===instId&&Number(row.pos)!==0);
   for(const pos of rows){
    const side=pos.posSide==="net"?(Number(pos.pos)>0?"long":"short"):pos.posSide;
    const match=leverage.data.find(row=>row.instId===instId&&row.mgnMode==="isolated"&&row.posSide===pos.posSide);
    if(!match||numeric(match.lever)!==numeric(pos.lever)||!["long","short"].includes(side))fail("LEVERAGE_CONFIGURATION_MISMATCH");
   }
   instruments[instId]=instrument;
   marketSnapshots[instId]=marketSnapshot;
  }));
  const reconciled=buildOkxDemoFuturesRiskState({mode,balance,positions,accountConfig, instruments,marketSnapshots,now,maxMarketDataAgeMs,maxLeverage});
  return Object.freeze({...reconciled,...strategyMetrics(await getStrategyRiskMetrics()),accountSnapshotTimestamp:snapshotTimestamp});
 };
}
