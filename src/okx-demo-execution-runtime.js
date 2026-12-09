import { createGoogleReviewerAuthenticator } from "./google-reviewer-authenticator.js";
import { createGoogleReviewerOAuthHandler } from "./google-reviewer-oauth-handler.js";
import { createGoogleReviewerSessionAuthenticator } from "./google-reviewer-session-authenticator.js";
import { createCloudflareAccessReviewerAuthenticator } from "./cloudflare-access-reviewer-authenticator.js";
import { createOkxDemoWebCryptoSigner } from "./okx-demo-webcrypto-signer.js";
import { createOkxDemoOrderSigner } from "./okx-demo-order-signer.js";
import { createOkxDemoCancelSigner } from "./okx-demo-cancel-signer.js";
import { createOkxDemoCancellationClient } from "./okx-demo-cancellation-client.js";
import { createOkxDemoWorkerAccountClient } from "./okx-demo-worker-account-client.js";
import { createOkxPublicSwapClient } from "./okx-public-swap-client.js";
import { createOkxDemoStrategyScanner } from "./okx-demo-strategy-scanner.js";
import { loadOkxDemoHistoryCandles } from "./okx-demo-history-candle-loader.js";
import { runOkxDemoStrategyBacktest } from "./okx-demo-strategy-backtest.js";
import { handleOkxDemoStrategyBacktestRequest } from "./okx-demo-strategy-backtest-handler.js";
import { createOkxDemoRiskStateProvider } from "./okx-demo-risk-state-provider.js";
import { createStrategyRiskMetricsProvider } from "./strategy-risk-metrics-provider.js";
import { createOkxDemoExecutionCoordinator } from "./okx-demo-execution-coordinator.js";
import { createOkxDemoDurableApprovalGate } from "./okx-demo-durable-approval-gate.js";
import { createOkxDemoExecutionClient } from "./okx-demo-execution-client.js";
import { createOkxDemoOrderReconciler } from "./okx-demo-order-reconciler.js";
import { createOkxDemoExecutionHttpHandler } from "./okx-demo-execution-http-handler.js";
import { getOkxDemoExecutionLedgerStub } from "./okx-demo-execution-ledger-binding.js";
import { DEFAULT_FUTURES_POLICY } from "./futures-risk-engine.js";
import { syncOkxDemoPnlHistory, syncOkxDemoPnlHistoryIncremental } from "./okx-demo-history-importer.js";
import { syncOkxDemoEquitySnapshot } from "./okx-demo-equity-snapshot.js";

function fail(code){throw new Error(code);}
const text=value=>typeof value==="string"&&value.trim().length>0;

function vnRiskWindow(now,initialEquityUsdt){
 const offset=7*60*60*1000,localNow=now+offset;
 const dayStart=Math.floor(localNow/86400000)*86400000-offset;
 const weekday=new Date(localNow).getUTCDay(),daysSinceMonday=(weekday+6)%7;
 return Object.freeze({now,dayStart,weekStart:dayStart-daysSinceMonday*86400000,
  initialEquityUsdt,maxSnapshotAgeMs:5000,maxPnlAgeMs:300000});
}

/**
 * Composes the Preview-only execution graph. Construction is inert: it creates
 * clients and adapters but sends no request and submits no order. The Worker
 * calls this factory only after the explicit Preview execution feature flag.
 */
export async function createOkxDemoExecutionRuntime({
 env,accessIdentity=null,fetchImpl=globalThis.fetch,cryptoProvider=globalThis.crypto,clock=()=>Date.now()
}={}){
 if(!env||env.OKX_DEMO_MODE!=="demo")fail("DEMO_MODE_REQUIRED");
 const executionEnabled=env.OKX_DEMO_EXECUTION_ENABLED==="true";
 const orderWritesEnabled=executionEnabled&&env.OKX_DEMO_ORDER_WRITES_ENABLED==="true";
 if(typeof fetchImpl!=="function"||!cryptoProvider?.subtle||typeof clock!=="function")fail("PREVIEW_RUNTIME_PLATFORM_REQUIRED");
 const allowedSubjects=text(env.GOOGLE_REVIEWER_SUBJECTS)
  ?env.GOOGLE_REVIEWER_SUBJECTS.split(",").map(value=>value.trim()):[];
 const validSubjects=allowedSubjects.length>0&&allowedSubjects.every(value=>/^[A-Za-z0-9_-]{1,256}$/.test(value))&&new Set(allowedSubjects).size===allowedSubjects.length;
 const validClientId=typeof env.GOOGLE_OAUTH_CLIENT_ID==="string"&&env.GOOGLE_OAUTH_CLIENT_ID.trim()===env.GOOGLE_OAUTH_CLIENT_ID&&env.GOOGLE_OAUTH_CLIENT_ID.length>=10&&env.GOOGLE_OAUTH_CLIENT_ID.length<=512;
 const validClientSecret=typeof env.GOOGLE_OAUTH_CLIENT_SECRET==="string"&&env.GOOGLE_OAUTH_CLIENT_SECRET.length>0&&env.GOOGLE_OAUTH_CLIENT_SECRET.length<=1024;
 const oauthConfigured=validSubjects&&validClientId&&validClientSecret;
 const oauthScopeId=env.OKX_DEMO_OAUTH_SCOPE_ID;
 const strategyScopeId=env.OKX_DEMO_EXECUTION_SCOPE_ID;
 if(!text(oauthScopeId))fail("PREVIEW_OAUTH_SCOPE_REQUIRED");
 if(!text(strategyScopeId))fail(executionEnabled?"PREVIEW_EXECUTION_CONFIGURATION_REQUIRED":"PREVIEW_EXECUTION_SCOPE_REQUIRED");
 // Keep reviewer sessions isolated from strategy state in every mode. The
 // execution scope is stable while execution flags are off, so a baseline
 // created by read-only diagnostics is the same baseline execution later reads.
 const oauthLedger=getOkxDemoExecutionLedgerStub(env,oauthScopeId);
 const ledger=getOkxDemoExecutionLedgerStub(env,strategyScopeId);
 // Session inspection and protected-route denial must remain available in a
 // Preview that intentionally has no OAuth secrets. OAuth start/callback stay
 // closed until the complete client and reviewer allowlist are configured.
 const authenticateGoogle=oauthConfigured?createGoogleReviewerAuthenticator({
  clientId:env.GOOGLE_OAUTH_CLIENT_ID,allowedSubjects,fetchImpl,cryptoProvider,clock
 }):async()=>null;
 const oauthEnv=oauthConfigured?env:{
  ...env,GOOGLE_OAUTH_CLIENT_ID:"",GOOGLE_OAUTH_CLIENT_SECRET:""
 };
 const authenticateRequest=accessIdentity?createCloudflareAccessReviewerAuthenticator({
  executionLedger:oauthLedger,identity:accessIdentity,expectedEmail:env.OKX_DEMO_ACCESS_REVIEWER_EMAIL,
  cryptoProvider,clock,subject:env.OKX_DEMO_ACCESS_REVIEWER_SUBJECT||"cloudflare-access-owner"
 }):createGoogleReviewerSessionAuthenticator({executionLedger:oauthLedger,cryptoProvider,clock});
 const oauthHandler=createGoogleReviewerOAuthHandler({
  env:oauthEnv,executionLedger:oauthLedger,authenticateGoogle,fetchImpl,cryptoProvider,clock
 });
 const sessionStatus=async request=>{
  const reviewer=await authenticateRequest(request);
  return new Response(JSON.stringify({authenticated:Boolean(reviewer)}),{
   status:200,headers:{"content-type":"application/json; charset=utf-8",
    "cache-control":"no-store, max-age=0","pragma":"no-cache",
    "x-content-type-options":"nosniff","vary":"cookie"}
  });
 };
 const accountHealth=async(request,existingClient=null)=>{
  const reviewer=await authenticateRequest(request);
  const headers={"content-type":"application/json; charset=utf-8","cache-control":"no-store, max-age=0",
   "pragma":"no-cache","x-content-type-options":"nosniff","vary":"cookie"};
  if(!reviewer||!Array.isArray(reviewer.roles)||!reviewer.roles.includes("reviewer")){
   return new Response(JSON.stringify({error:"REVIEWER_AUTHENTICATION_REQUIRED"}),{status:401,headers});
  }
  const credentials=["OKX_DEMO_API_KEY","OKX_DEMO_SECRET_KEY","OKX_DEMO_PASSPHRASE"];
  const missingCredentials=credentials.filter(key=>!text(env[key]));
  if(missingCredentials.length){
   return new Response(JSON.stringify({error:"DEMO_ACCOUNT_READ_UNAVAILABLE",diagnostic:"PREVIEW_CREDENTIALS_MISSING",missingCount:missingCredentials.length}),{status:503,headers});
  }
  const now=clock();
  if(!Number.isSafeInteger(now)||now<=0){
   return new Response(JSON.stringify({error:"DEMO_ACCOUNT_READ_UNAVAILABLE",diagnostic:"PREVIEW_CLOCK_INVALID"}),{status:503,headers});
  }
  let stage="CLIENT_INIT";
  try{
   const client=existingClient||createOkxDemoWorkerAccountClient({
    mode:"demo",readOnly:true,
    signer:createOkxDemoWebCryptoSigner({mode:"demo",readOnly:true,
     apiKey:env.OKX_DEMO_API_KEY,secretKey:env.OKX_DEMO_SECRET_KEY,
     passphrase:env.OKX_DEMO_PASSPHRASE,cryptoProvider,clock}),
    fetchImpl,timeoutMs:5000
   });
   stage="ACCOUNT_CONFIG";
   const config=await client.getAccountConfig();
   stage="BALANCE";
   const balance=await client.getBalance();
   stage="POSITIONS";
   const positions=await client.getPositions();
   stage="POSITION_RISK";
   const risk=await client.getAccountPositionRisk();
   stage="RESPONSE_VALIDATION";
   const validTagged=value=>value?.source==="OKX_DEMO_PRIVATE_REST"&&value.mode==="demo"&&value.readOnly===true&&Array.isArray(value.data);
   if(!validTagged(config)||!validTagged(balance)||!validTagged(positions)||!validTagged(risk)||
      config.data.length!==1||!Array.isArray(balance.data[0]?.details)||
      !Array.isArray(risk.data[0]?.posData))throw new Error("DEMO_ACCOUNT_READ_INVALID");
   return new Response(JSON.stringify({
    status:"OK",mode:"demo",readOnly:true,exchangeOrderWrites:false,
    observedAt:now,positionMode:config.data[0].posMode,
    balanceAssetCount:balance.data[0].details.length,
    positionsCount:positions.data.length,
    riskPositionCount:risk.data[0].posData.length
   }),{status:200,headers});
  }catch(error){
   const knownCodes=new Set(["OKX_DEMO_HTTP_ERROR","OKX_DEMO_CONTENT_TYPE_INVALID","OKX_DEMO_RESPONSE_TOO_LARGE",
    "OKX_DEMO_JSON_INVALID","OKX_DEMO_API_ERROR","OKX_DEMO_RESPONSE_INVALID","OKX_DEMO_ACCOUNT_CONFIG_INVALID",
    "OKX_DEMO_BALANCE_INVALID","OKX_DEMO_POSITIONS_INVALID","OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID",
    "DEMO_ACCOUNT_READ_INVALID","OKX_DEMO_REQUEST_TIMEOUT","WEB_CRYPTO_UNAVAILABLE","INVALID_CLOCK",
    "OKX_DEMO_SIGNING_FAILED","OKX_DEMO_FETCH_FAILED","OKX_DEMO_REDIRECT_LOCATION_MISSING","OKX_DEMO_REDIRECT_BLOCKED"]);
   const rawCode=typeof error?.message==="string"?error.message:"";
   const safeExchangeCode=/^OKX_DEMO_(?:HTTP_STATUS_\d{3}_API_CODE_(?:\d{5}|UNKNOWN)|API_CODE_(?:\d{5}|UNKNOWN))$/.test(rawCode);
   const safeRedirectCode=/^OKX_DEMO_REDIRECT_STATUS_3\d{2}_HOST_(?:openapi\.okx\.com|www\.okx\.com|us\.okx\.com|eea\.okx\.com|tr\.okx\.com)$/.test(rawCode);
   const diagnostic=knownCodes.has(rawCode)||safeExchangeCode||safeRedirectCode?rawCode:"OKX_DEMO_TRANSPORT_OR_SIGNING_ERROR";
   return new Response(JSON.stringify({error:"DEMO_ACCOUNT_READ_UNAVAILABLE",stage,diagnostic}),{status:503,headers});
  }
 };
 const riskDiagnosticResponse=async(request,existingProvider=null)=>{
  const reviewer=await authenticateRequest(request);
  const headers={"content-type":"application/json; charset=utf-8","cache-control":"no-store, max-age=0",
   "pragma":"no-cache","x-content-type-options":"nosniff","vary":"cookie"};
  if(!reviewer||!Array.isArray(reviewer.roles)||!reviewer.roles.includes("reviewer")){
   return new Response(JSON.stringify({error:"REVIEWER_AUTHENTICATION_REQUIRED"}),{status:401,headers});
  }
  const credentials=["OKX_DEMO_API_KEY","OKX_DEMO_SECRET_KEY","OKX_DEMO_PASSPHRASE"];
  const missingCredentials=credentials.filter(key=>!text(env[key]));
  if(missingCredentials.length){
   return new Response(JSON.stringify({error:"DEMO_RISK_DIAGNOSTIC_UNAVAILABLE",diagnostic:"PREVIEW_CREDENTIALS_MISSING",missingCount:missingCredentials.length}),{status:503,headers});
  }
  try{
   let provider=existingProvider;
   if(!provider){
    const accountClient=createOkxDemoWorkerAccountClient({
     mode:"demo",readOnly:true,
     signer:createOkxDemoWebCryptoSigner({mode:"demo",readOnly:true,
      apiKey:env.OKX_DEMO_API_KEY,secretKey:env.OKX_DEMO_SECRET_KEY,
      passphrase:env.OKX_DEMO_PASSPHRASE,cryptoProvider,clock}),
     fetchImpl,timeoutMs:5000
    });
    const publicClient=createOkxPublicSwapClient({fetchImpl,timeoutMs:5000});
    // Reconcile all four realized-PnL history streams before calculating risk.
    // Each pass is bounded and resumable; every exchange request is a Demo GET.
    const pnlImport=await syncOkxDemoPnlHistory({
     mode:"demo",accountClient,ledger,clock,limit:100,maxPagesPerStream:2
    });
    if(!pnlImport.complete){
     fail("STRATEGY_PNL_IMPORT_INCOMPLETE");
    }
    const incrementalImport=await syncOkxDemoPnlHistoryIncremental({
     mode:"demo",accountClient,ledger,clock,limit:100,maxPagesPerStream:2
    });
    if(!incrementalImport.complete){
     fail("STRATEGY_PNL_IMPORT_INCOMPLETE");
    }
    // Seed the immutable strategy baseline from a fresh, authenticated Demo
    // USDT equity observation. Never infer or accept a caller-supplied balance.
    await syncOkxDemoEquitySnapshot({mode:"demo",accountClient,ledger,clock,maxExchangeSnapshotAgeMs:30000});
    const getRiskWindow=async()=>{
     const baseline=await ledger.getInitialEquityBaseline();
     if(!baseline||typeof baseline.equityUsdt!=="number"||baseline.equityUsdt<=0)fail("STRATEGY_EQUITY_BASELINE_REQUIRED");
     const now=clock();
     if(!Number.isSafeInteger(now)||now<=0)fail("INVALID_RISK_WINDOW_CLOCK");
     return vnRiskWindow(now,baseline.equityUsdt);
    };
    const getStrategyRiskMetrics=createStrategyRiskMetricsProvider({ledger,getRiskWindow});
    provider=createOkxDemoRiskStateProvider({
     mode:"demo",accountClient,publicClient,getStrategyRiskMetrics,clock,
     maxMarketDataAgeMs:DEFAULT_FUTURES_POLICY.maxMarketDataAgeMs,
     maxAccountSnapshotAgeMs:5000,maxLeverage:DEFAULT_FUTURES_POLICY.maxLeverage
    });
   }
   const state=await provider();
   return new Response(JSON.stringify({
    status:"OK",mode:"demo",source:state.source,readOnly:true,exchangeOrderWrites:false,
    equityUsdt:state.equityUsdt,positionMode:state.positionMode,
    openPositionCount:state.openPositions.length,totalExposureUsdt:state.totalExposureUsdt,
    usedMarginUsdt:state.usedMarginUsdt,dailyRealizedLossUsdt:state.dailyRealizedLossUsdt,
    weeklyRealizedLossUsdt:state.weeklyRealizedLossUsdt,strategyDrawdownUsdt:state.strategyDrawdownUsdt,
    accountSnapshotTimestamp:state.accountSnapshotTimestamp,reconciledAt:state.reconciledAt
   }),{status:200,headers});
  }catch(error){
   const allowed=new Set(["STRATEGY_EQUITY_BASELINE_REQUIRED","INVALID_RISK_WINDOW_CLOCK",
    "ACCOUNT_POSITION_SNAPSHOT_STALE","ACCOUNT_POSITION_SNAPSHOT_MISMATCH","UNTRUSTED_DEMO_ACCOUNT_RESPONSE",
    "OKX_DEMO_ACCOUNT_POSITION_RISK_INVALID","POSITION_SNAPSHOT_INVALID","UNSUPPORTED_OPEN_POSITION",
    "DUPLICATE_POSITION_RECORD","UNTRUSTED_LEVERAGE_RESPONSE","LEVERAGE_CONFIGURATION_MISMATCH",
    "OKX_ACCOUNT_MODE_NOT_SUPPORTED","USDT_EQUITY_MISSING_OR_AMBIGUOUS","CROSS_MARGIN_POSITION_BLOCKED",
    "POSITION_MODE_MISMATCH","POSITION_SIDE_INVALID","POSITION_LEVERAGE_LIMIT",
    "POSITION_MARGIN_CURRENCY_NOT_USDT","INSTRUMENT_METADATA_UNTRUSTED","MARKET_SNAPSHOT_MISSING",
    "MARKET_SNAPSHOT_STALE","POSITION_MARK_PRICE_DIVERGENCE","STRATEGY_RISK_METRICS_INVALID",
    "STRATEGY_RISK_LEDGER_REQUIRED","TRUSTED_RISK_WINDOW_PROVIDER_REQUIRED",
    "STRATEGY_PNL_IMPORT_INCOMPLETE"]);
   const raw=typeof error?.message==="string"?error.message:"";
   return new Response(JSON.stringify({error:"DEMO_RISK_DIAGNOSTIC_UNAVAILABLE",
    diagnostic:allowed.has(raw)?raw:"RISK_RECONCILIATION_FAILED"}),{status:503,headers});
  }
 };
 if(!executionEnabled||!orderWritesEnabled){
  return async request=>{
   const url=new URL(request.url);
   if(request.method==="GET"&&url.pathname==="/auth/session")return sessionStatus(request);
   if(request.method==="GET"&&url.pathname==="/api/demo/account/health")return accountHealth(request);
   if(request.method==="GET"&&url.pathname==="/api/demo/risk/diagnostics")return riskDiagnosticResponse(request);
   const oauthResponse=await oauthHandler(request);
   if(oauthResponse)return oauthResponse;
   const backtestResponse=await handleOkxDemoStrategyBacktestRequest(request,{authenticateRequest,fetchImpl,clock});
   return backtestResponse||new Response("Not Found",{status:404,headers:{"cache-control":"no-store"}});
  };
 }
 for(const key of ["OKX_DEMO_API_KEY","OKX_DEMO_SECRET_KEY","OKX_DEMO_PASSPHRASE","OKX_DEMO_EXECUTION_SCOPE_ID"]){
  if(!text(env[key]))fail("PREVIEW_EXECUTION_CONFIGURATION_REQUIRED");
 }
 const readSigner=createOkxDemoWebCryptoSigner({
  mode:"demo",readOnly:true,apiKey:env.OKX_DEMO_API_KEY,
  secretKey:env.OKX_DEMO_SECRET_KEY,passphrase:env.OKX_DEMO_PASSPHRASE,
  cryptoProvider,clock
 });
 const accountClient=createOkxDemoWorkerAccountClient({
  mode:"demo",readOnly:true,signer:readSigner,fetchImpl,timeoutMs:5000
 });
 const publicClient=createOkxPublicSwapClient({fetchImpl,timeoutMs:5000});
 const strategyScanner=createOkxDemoStrategyScanner({mode:"demo",publicClient,clock,bar:"5m",candleLimit:100});
 const strategyBacktestProvider={async runInstrument(instrumentId){
  const history=await loadOkxDemoHistoryCandles({mode:"demo",publicClient,instrumentId,clock,pageSize:300,maxPages:40,minCandles:500});
  return runOkxDemoStrategyBacktest({mode:"demo",instrumentId,payload:history,clock});
 }};
 const policy=DEFAULT_FUTURES_POLICY;
 const getRiskWindow=async()=>{
  const baseline=await ledger.getInitialEquityBaseline();
  if(!baseline||typeof baseline.equityUsdt!=="number"||baseline.equityUsdt<=0)fail("STRATEGY_EQUITY_BASELINE_REQUIRED");
  const now=clock();if(!Number.isSafeInteger(now)||now<=0)fail("INVALID_RISK_WINDOW_CLOCK");
  return vnRiskWindow(now,baseline.equityUsdt);
 };
 const getStrategyRiskMetrics=createStrategyRiskMetricsProvider({ledger,getRiskWindow});
 const riskStateProvider=createOkxDemoRiskStateProvider({
  mode:"demo",accountClient,publicClient,getStrategyRiskMetrics,clock,
  maxMarketDataAgeMs:policy.maxMarketDataAgeMs,maxAccountSnapshotAgeMs:5000,maxLeverage:policy.maxLeverage
 });
 async function refreshRiskState(){
  const initial=await syncOkxDemoPnlHistory({
   mode:"demo",accountClient,ledger,clock,limit:100,maxPagesPerStream:2
  });
  if(initial.complete){
   await syncOkxDemoPnlHistoryIncremental({
    mode:"demo",accountClient,ledger,clock,limit:100,maxPagesPerStream:2
   });
  }
  await syncOkxDemoEquitySnapshot({mode:"demo",accountClient,ledger,clock,maxExchangeSnapshotAgeMs:30000});
  return riskStateProvider();
 }
 const authenticate=authenticateRequest;
 const approvalGate=createOkxDemoDurableApprovalGate({ledger,authenticateRequest:authenticate});
 const signerAuthority=Object.freeze({capability:"preview-demo-order-signing"});
 const orderSigner={
  mode:"demo",writeEnabled:true,
  async signOrder(input){
   if(input?.authority!==signerAuthority||!input?.proposal)fail("SIGNING_AUTHORITY_REQUIRED");
   const [instrument,config]=await Promise.all([
    publicClient.getInstrument(input.proposal.instrumentId),accountClient.getAccountConfig()
   ]);
   if(config?.source!=="OKX_DEMO_PRIVATE_REST"||config.mode!=="demo"||config.readOnly!==true||config.data?.length!==1)fail("TRUSTED_ACCOUNT_CONFIG_REQUIRED");
   const positionMode=config.data[0].posMode;
   if(!["net_mode","long_short_mode"].includes(positionMode))fail("UNSUPPORTED_POSITION_MODE");
   const signer=createOkxDemoOrderSigner({
    mode:"demo",writeEnabled:true,apiKey:env.OKX_DEMO_API_KEY,
    secretKey:env.OKX_DEMO_SECRET_KEY,passphrase:env.OKX_DEMO_PASSPHRASE,
    signingAuthority:signerAuthority,
    trustedPolicy:{instrument,positionMode,maxNotionalUsdt:policy.maxPositionNotionalUsdt,maxMarketDataAgeMs:policy.maxMarketDataAgeMs},
    trustedMarketSnapshotProvider:instId=>publicClient.getMarketSnapshot(instId),
    cryptoProvider,clock
   });
   return signer.signOrder(input);
  }
 };
 const executionClient=createOkxDemoExecutionClient({
  mode:"demo",writeEnabled:true,signer:orderSigner,signerAuthority,ledger,
  getReconciledState:refreshRiskState,getLeverageInfo:instId=>accountClient.getLeverageInfo(instId),
  policy,fetchImpl,timeoutMs:8000,clock
 });
 const reconciler=createOkxDemoOrderReconciler({
  mode:"demo",accountClient,getRiskState:refreshRiskState,ledger,clock,maxSnapshotAgeMs:5000
 });
 const cancelSignerAuthority=Object.freeze({capability:"preview-demo-cancel-signing"});
 const cancelSigner=createOkxDemoCancelSigner({
  mode:"demo",writeEnabled:true,apiKey:env.OKX_DEMO_API_KEY,
  secretKey:env.OKX_DEMO_SECRET_KEY,passphrase:env.OKX_DEMO_PASSPHRASE,
  signingAuthority:cancelSignerAuthority,cryptoProvider,clock
 });
 const cancellationClient=createOkxDemoCancellationClient({
  mode:"demo",writeEnabled:true,signer:cancelSigner,signerAuthority:cancelSignerAuthority,
  ledger,accountClient,reconciler,fetchImpl,clock,timeoutMs:8000
 });
 const coordinator=createOkxDemoExecutionCoordinator({
  mode:"demo",accountScopeId:env.OKX_DEMO_EXECUTION_SCOPE_ID,
  getRiskState:refreshRiskState,publicClient,getLeverageInfo:instId=>accountClient.getLeverageInfo(instId),ledger,approvalGate,
  executionClient,reconciler,strategyScanner,strategyBacktestProvider,policy,cryptoProvider,clock,approvalTtlMs:60000,maxSnapshotAgeMs:5000
 });
 const executionHandler=createOkxDemoExecutionHttpHandler({
  enabled:true,coordinator,ledger,authenticateRequest:authenticate,cancellationClient
 });
 return async request=>{
  const url=new URL(request.url);
  if(request.method==="GET"&&url.pathname==="/auth/session")return sessionStatus(request);
  if(request.method==="GET"&&url.pathname==="/api/demo/account/health")return accountHealth(request,accountClient);
  if(request.method==="GET"&&url.pathname==="/api/demo/risk/diagnostics")return riskDiagnosticResponse(request,riskStateProvider);
  const oauthResponse=await oauthHandler(request);
  if(oauthResponse)return oauthResponse;
  const backtestResponse=await handleOkxDemoStrategyBacktestRequest(request,{authenticateRequest:authenticate,fetchImpl,clock});
  return backtestResponse||executionHandler(request);
 };
}
