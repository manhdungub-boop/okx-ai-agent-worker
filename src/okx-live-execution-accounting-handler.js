import { createOkxLiveReadOnlySigner } from "./okx-live-readonly-signer.js";
import { createOkxLiveReadOnlyClient } from "./okx-live-readonly-client.js";
import { createOkxLiveExecutionLedgerAdapter } from "./okx-live-execution-ledger-adapter.js";
import { syncOkxLiveEquitySnapshot } from "./okx-live-equity-snapshot.js";
import { syncOkxLivePnlHistory, syncOkxLivePnlHistoryIncremental } from "./okx-live-history-importer.js";
import { loadOkxLivePreviewRiskPolicy } from "./okx-live-preview-risk-policy.js";

const HEADERS=Object.freeze({"content-type":"application/json; charset=utf-8","cache-control":"no-store, max-age=0",pragma:"no-cache","x-content-type-options":"nosniff","referrer-policy":"no-referrer",vary:"cookie"});
const text=value=>typeof value==="string"&&value.trim().length>0;
function fail(code){throw new Error(code);}
function json(status,body){return new Response(JSON.stringify(body),{status,headers:HEADERS});}
function sameSecret(left,right){if(typeof left!=="string"||typeof right!=="string"||left.length!==right.length)return false;let diff=0;for(let i=0;i<left.length;i++)diff|=left.charCodeAt(i)^right.charCodeAt(i);return diff===0;}
function safeCode(error){const code=error&&typeof error.message==="string"?error.message:"";return /^[A-Z0-9_]{1,64}$/.test(code)?code:"LIVE_ACCOUNTING_SYNC_FAILED";}
function reviewerCookie(request){const raw=request.headers.get("cookie")||"";for(const part of raw.split(";")){const item=part.trim();const i=item.indexOf("=");if(i>0&&item.slice(0,i)==="__Host-okx_live_reviewer_session")return item.slice(i+1);}return null;}
function summarizeStreams(streams){if(!Array.isArray(streams))return [];return streams.map(item=>({streamKey:typeof item?.streamKey==="string"?item.streamKey:null,complete:item?.complete===true||item?.status==="COMPLETE",status:typeof item?.status==="string"?item.status:null,rowsCommitted:Number.isSafeInteger(item?.rowsCommitted)?item.rowsCommitted:Number.isSafeInteger(item?.appendedThisRun)?item.appendedThisRun:null,pagesCommitted:Number.isSafeInteger(item?.pagesCommitted)?item.pagesCommitted:Number.isSafeInteger(item?.pagesThisRun)?item.pagesThisRun:null}));}

/**
 * Reviewer-only accounting sync. Exchange access is GET-only; POST writes only
 * to the isolated Live Durable Object ledger. There is deliberately no order
 * submission/cancellation/transfer route in this handler.
 */
export function createOkxLiveExecutionAccountingHandler({
  env,authenticateRequest,ledgerStubFactory,fetchImpl=globalThis.fetch,
  cryptoProvider=globalThis.crypto,clock=()=>Date.now(),
  signerFactory=createOkxLiveReadOnlySigner,clientFactory=createOkxLiveReadOnlyClient,
  equitySync=syncOkxLiveEquitySnapshot,pnlSync=syncOkxLivePnlHistory,
  incrementalPnlSync=syncOkxLivePnlHistoryIncremental,maxPagesPerStream=2
}={}){
 if(typeof authenticateRequest!=="function"||typeof ledgerStubFactory!=="function"||typeof fetchImpl!=="function"||typeof clock!=="function"||typeof signerFactory!=="function"||typeof clientFactory!=="function"||typeof equitySync!=="function"||typeof pnlSync!=="function"||typeof incrementalPnlSync!=="function"||!Number.isSafeInteger(maxPagesPerStream)||maxPagesPerStream<1||maxPagesPerStream>10)fail("LIVE_ACCOUNTING_HANDLER_CONFIGURATION_INVALID");
 return async function handleLiveAccounting(request){
  const url=new URL(request.url);
  if(!["/api/live/execution/accounting/status","/api/live/execution/accounting/sync","/api/live/execution/kill-switch/activate"].includes(url.pathname))return json(404,{error:"NOT_FOUND"});
  let reviewer=null;try{reviewer=await authenticateRequest(request);}catch{reviewer=null;}
  if(!reviewer||!Array.isArray(reviewer.roles)||!reviewer.roles.includes("reviewer")||!text(reviewer.csrfToken))return json(401,{error:"REVIEWER_AUTHENTICATION_REQUIRED"});
  let stub,ledger;
  try{stub=ledgerStubFactory(env);ledger=createOkxLiveExecutionLedgerAdapter(stub,{internalRpcCapability:env?.OKX_LIVE_INTERNAL_RPC_SECRET});}catch(error){return json(503,{error:"LIVE_ACCOUNTING_UNAVAILABLE",diagnosticCode:safeCode(error)});}
  if(request.method==="GET"&&url.pathname==="/api/live/execution/accounting/status"){
   try{
    const [freeze,baseline,latest,streams]=await Promise.all([ledger.getFreeze(),ledger.getInitialEquityBaseline(),ledger.getLatestEquitySnapshotAt(),ledger.getStrategyImportStreams()]);
    const credentialsPresent=[env?.OKX_LIVE_READONLY_API_KEY,env?.OKX_LIVE_READONLY_SECRET_KEY,env?.OKX_LIVE_READONLY_PASSPHRASE].every(text);
    const riskPolicy=loadOkxLivePreviewRiskPolicy(env?.OKX_LIVE_RISK_POLICY_JSON);
    const summary=summarizeStreams(streams);
    return json(200,{status:"ACCOUNTING_STATUS",mode:"live",readOnly:true,writeEnabled:false,exchangeOrderWrites:false,orderRoutesEnabled:false,credentialsPresent,riskPolicyConfigured:riskPolicy.valid,riskPolicyStatus:riskPolicy.valid?riskPolicy.status:"NOT_CONFIGURED_OR_INVALID",riskPolicyExecutable:false,riskPolicySummary:riskPolicy.valid?riskPolicy.summary:null,riskPolicyDiagnostic:riskPolicy.valid?null:riskPolicy.code,riskWindowTimezoneConfigured:text(env?.OKX_LIVE_RISK_WINDOW_TIMEZONE),frozen:freeze?.frozen!==false,equityBaseline:baseline?{equityUsdt:baseline.equityUsdt,occurredAt:baseline.occurredAt}:null,latestEquitySnapshotAt:latest??null,pnlImportStreams:summary,completedPnlStreams:summary.filter(x=>x.complete).length,csrfToken:reviewer.csrfToken});
   }catch(error){return json(503,{error:"LIVE_ACCOUNTING_STATUS_UNAVAILABLE",diagnosticCode:safeCode(error)});}
  }
  if(request.method!=="POST")return json(405,{error:"METHOD_NOT_ALLOWED"});
  const origin=request.headers.get("origin");if(origin!==url.origin)return json(403,{error:"CSRF_ORIGIN_REJECTED"});
  if(!sameSecret(request.headers.get("x-csrf-token"),reviewer.csrfToken))return json(403,{error:"CSRF_TOKEN_INVALID"});
  if(url.pathname==="/api/live/execution/kill-switch/activate"){
   const contentType=request.headers.get("content-type")||"";if(!/^application\/json(?:\s*;|$)/i.test(contentType))return json(415,{error:"JSON_BODY_REQUIRED"});
   const declared=Number(request.headers.get("content-length")||"0");if(Number.isFinite(declared)&&declared>512)return json(413,{error:"REQUEST_BODY_TOO_LARGE"});
   let body={};try{const raw=await request.text();if(raw.length>512)return json(413,{error:"REQUEST_BODY_TOO_LARGE"});body=raw?JSON.parse(raw):{};}catch{return json(400,{error:"REQUEST_BODY_INVALID"});}
   if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>k!=="reason"))return json(400,{error:"REQUEST_OPTIONS_NOT_SUPPORTED"});
   const reason=body.reason===undefined?"OPERATOR_EMERGENCY_STOP":body.reason;
   if(typeof reason!=="string"||!/^[A-Z0-9_]{1,64}$/.test(reason))return json(400,{error:"INVALID_KILL_SWITCH_REASON"});
   const sessionSecret=reviewerCookie(request);if(!text(sessionSecret))return json(401,{error:"REVIEWER_SESSION_COOKIE_REQUIRED"});
   try{const stop=await ledger.activateOperatorKillSwitch({sessionSecret,reason});return json(200,{status:"OPERATOR_STOP_ACTIVE",mode:"live",writeEnabled:false,exchangeOrderWrites:false,killSwitch:stop});}
   catch(error){return json(503,{error:"OPERATOR_KILL_SWITCH_UNAVAILABLE",diagnosticCode:safeCode(error)});}
  }
  if(url.pathname!=="/api/live/execution/accounting/sync")return json(404,{error:"NOT_FOUND"});
  const contentType=request.headers.get("content-type")||"";if(!/^application\/json(?:\s*;|$)/i.test(contentType))return json(415,{error:"JSON_BODY_REQUIRED"});
  const declared=Number(request.headers.get("content-length")||"0");if(Number.isFinite(declared)&&declared>1024)return json(413,{error:"REQUEST_BODY_TOO_LARGE"});
  let body={};try{const raw=await request.text();if(raw.length>1024)return json(413,{error:"REQUEST_BODY_TOO_LARGE"});body=raw?JSON.parse(raw):{};}catch{return json(400,{error:"REQUEST_BODY_INVALID"});}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).length!==0)return json(400,{error:"REQUEST_OPTIONS_NOT_SUPPORTED"});
  const keys=["OKX_LIVE_READONLY_API_KEY","OKX_LIVE_READONLY_SECRET_KEY","OKX_LIVE_READONLY_PASSPHRASE"];
  if(!env||keys.some(key=>!text(env[key])))return json(503,{error:"LIVE_ACCOUNTING_UNAVAILABLE",diagnosticCode:"LIVE_CREDENTIALS_MISSING"});
  const now=clock();if(!Number.isSafeInteger(now)||now<=0)return json(503,{error:"LIVE_ACCOUNTING_UNAVAILABLE",diagnosticCode:"CLOCK_INVALID"});
  try{
   const signer=signerFactory({mode:"live",readOnly:true,apiKey:env.OKX_LIVE_READONLY_API_KEY,secretKey:env.OKX_LIVE_READONLY_SECRET_KEY,passphrase:env.OKX_LIVE_READONLY_PASSPHRASE,cryptoProvider,clock});
   const accountClient=clientFactory({mode:"live",readOnly:true,signer,fetchImpl,timeoutMs:5000});
   const accountConfig=await accountClient.getAccountConfig();
   if(accountConfig?.source!=="OKX_LIVE_PRIVATE_READ"||accountConfig.mode!=="live"||accountConfig.readOnly!==true||!Array.isArray(accountConfig.data)||accountConfig.data.length!==1||accountConfig.data[0]?.perm!=="read_only")fail("LIVE_API_KEY_PERMISSION_NOT_READ_ONLY");
   const accountUid=accountConfig.data[0]?.uid;
   if(typeof accountUid!=="string"||!/^\d{1,24}$/.test(accountUid))fail("LIVE_ACCOUNT_IDENTITY_UNVERIFIED");
   const storedIdentity=await ledger.getAccountIdentity();
   const [priorBaseline,priorLatest,priorStreams]=await Promise.all([
    ledger.getInitialEquityBaseline(),ledger.getLatestEquitySnapshotAt(),ledger.getStrategyImportStreams()
   ]);
   const ledgerHasAccountingData=Boolean(priorBaseline||priorLatest||(Array.isArray(priorStreams)&&priorStreams.length>0));
   if(storedIdentity){
    if(storedIdentity.accountUid!==accountUid)fail("LIVE_ACCOUNT_IDENTITY_MISMATCH");
   }else if(ledgerHasAccountingData){
    // A populated, unbound ledger must be compared with the legacy account that
    // produced its history. Both probes are GET /account/config only.
    const legacyCredentials={apiKey:env.OKX_LIVE_API_KEY,secretKey:env.OKX_LIVE_SECRET_KEY,passphrase:env.OKX_LIVE_PASSPHRASE};
    if(!Object.values(legacyCredentials).every(text))fail("LIVE_ACCOUNT_IDENTITY_UNVERIFIED");
    const legacySigner=signerFactory({mode:"live",readOnly:true,...legacyCredentials,cryptoProvider,clock});
    const legacyClient=clientFactory({mode:"live",readOnly:true,signer:legacySigner,fetchImpl,timeoutMs:5000});
    const legacyConfig=await legacyClient.getAccountConfig();
    if(legacyConfig?.source!=="OKX_LIVE_PRIVATE_READ"||legacyConfig.mode!=="live"||legacyConfig.readOnly!==true||
      !Array.isArray(legacyConfig.data)||legacyConfig.data.length!==1||legacyConfig.data[0]?.perm!=="read_only"||
      legacyConfig.data[0]?.uid!==accountUid)fail("LIVE_ACCOUNT_IDENTITY_MISMATCH");
    await ledger.bindAccountIdentity({accountUid,legacyAccountUid:legacyConfig.data[0].uid});
   }else{
    // A genuinely empty ledger has no prior account history to migrate. Bind it
    // directly to the dedicated key, without requiring obsolete legacy secrets.
    await ledger.bindAccountIdentity({accountUid});
   }
   const equity=await equitySync({mode:"live",accountClient,ledger,clock});
   const requiredStreams=["okx_live_fills:BTC-USDT-SWAP","okx_live_fills:ETH-USDT-SWAP","okx_live_funding:BTC-USDT-SWAP","okx_live_funding:ETH-USDT-SWAP"];
   const initialHistoryComplete=requiredStreams.every(key=>priorStreams.some(item=>item.streamKey===key&&item.complete===true));
   const pnl=initialHistoryComplete
     ? await incrementalPnlSync({mode:"live",accountClient,ledger,clock,maxPagesPerStream})
     : await pnlSync({mode:"live",accountClient,ledger,clock,maxPagesPerStream});
   const [baseline,latest,streams]=await Promise.all([ledger.getInitialEquityBaseline(),ledger.getLatestEquitySnapshotAt(),ledger.getStrategyImportStreams()]);
   const summary=summarizeStreams(streams);
   return json(pnl.complete?200:202,{status:pnl.complete?"ACCOUNTING_SYNC_COMPLETE":"MORE_HISTORY_PAGES_REQUIRED",mode:"live",readOnly:true,writeEnabled:false,exchangeOrderWrites:false,orderExecution:false,equitySnapshotRecorded:equity?.appended===true,equitySnapshotDuplicate:equity?.duplicate===true,equityBaseline:baseline?{equityUsdt:baseline.equityUsdt,occurredAt:baseline.occurredAt}:null,latestEquitySnapshotAt:latest??null,pnlHistory:{complete:pnl.complete,streams:summarizeStreams(pnl.streams)},pnlImportStreams:summary,completedPnlStreams:summary.filter(x=>x.complete).length});
  }catch(error){return json(503,{error:"LIVE_ACCOUNTING_SYNC_FAILED",diagnosticCode:safeCode(error)});}
 };
}
