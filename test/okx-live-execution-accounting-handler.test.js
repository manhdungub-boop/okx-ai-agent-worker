import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createOkxLiveExecutionAccountingHandler } from "../src/okx-live-execution-accounting-handler.js";

const now=1800000000000,csrf="a".repeat(64),internalRpcCapability="INTERNAL_RPC_CAPABILITY_FOR_TESTS_0123456789ABCDEF";
const approvedRiskPolicyJson=await readFile(new URL("../docs/okx-live-risk-policy-proposal.json",import.meta.url),"utf8");
function fixture({auth={subject:"reviewer",roles:["reviewer"],csrfToken:csrf},credentials=true,riskPolicy=approvedRiskPolicyJson,permission="read_only",legacyCredentials=true,legacyCredentialsOnly=false,legacyUid="123456789012345678",accountUid="123456789012345678",legacyPermission="read_only",initialAccountIdentity=null,initialBaseline=null,initialLatest=null,initialStreams=[]}={}){
 const state={baseline:initialBaseline,latest:initialLatest,streams:new Map(initialStreams),calls:[],stopCalls:[],equitySyncCalls:0,accountIdentity:initialAccountIdentity};
 const stub={
  createExecutionIntent:async()=>{},approveExecutionIntent:async()=>{},rejectExecutionIntent:async()=>{},claimExecutionSubmission:async()=>{},recordExecutionSubmissionOutcome:async()=>{},recordExecutionReconciliation:async()=>{},freezeExecutionScope:async()=>{},deferExecutionReconciliation:async()=>{},recoverAbandonedExecutionSubmissions:async()=>{},listExecutionReconciliationCandidates:async()=>{},getExecutionIntent:async()=>{},getExecutionEvents:async()=>{},getExecutionReconciliations:async()=>{},getExecutionFreeze:async()=>({frozen:false}),activateExecutionOperatorKillSwitch:async input=>{state.stopCalls.push(input);return {active:true,reason:input.reason,actor:"reviewer",activatedAt:now};},getExecutionRiskMetrics:async()=>{},getExecutionAccountIdentity:async()=>state.accountIdentity?{accountUid:state.accountIdentity}:null,bindExecutionAccountIdentity:async({accountUid,legacyAccountUid})=>{if(legacyAccountUid!==undefined&&accountUid!==legacyAccountUid)throw new Error("LIVE_ACCOUNT_IDENTITY_MISMATCH");if(state.accountIdentity&&state.accountIdentity!==accountUid)throw new Error("LIVE_ACCOUNT_IDENTITY_MISMATCH");state.accountIdentity=accountUid;return {bound:true,accountUid};},getExecutionInitialEquityBaseline:async()=>state.baseline,recordExecutionInitialEquityBaseline:async input=>{state.baseline=input;return input;},appendExecutionEquitySnapshot:async input=>{state.latest=input.occurredAt;return {appended:true,duplicate:false};},getExecutionLatestEquitySnapshotAt:async()=>state.latest,getExecutionNextReconciliationAt:async()=>null,
  getExecutionImportCheckpoint:async key=>state.streams.get(key)||null,
  commitExecutionPnlImportPage:async input=>{state.streams.set(input.streamKey,{complete:input.complete,cursorBillId:input.cursorBillId,baselineHighWaterBillId:input.baselineHighWaterBillId||"0",pagesCommitted:1,rowsCommitted:input.page.data.length});return {appended:0,duplicates:0};},
  backfillExecutionImportBaselineHighWater:async key=>{const old=state.streams.get(key)||{};state.streams.set(key,{...old,baselineHighWaterBillId:"0"});return true;},getExecutionImportBaselineBackfillAudit:async()=>null,getExecutionStrategyImportStreams:async()=>[...state.streams].map(([streamKey,v])=>({streamKey,...v})),getExecutionIncrementalRefreshState:async()=>null,beginExecutionIncrementalRefresh:async()=>null,commitExecutionIncrementalPnlRefreshPage:async()=>null
 };
 const account={getAccountConfig:async()=>({source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{perm:permission,uid:accountUid}]}),getAccountPositionRisk:async()=>({source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{ts:String(now-1000),balData:[{ccy:"USDT",eq:"50"}],posData:[]}]}),getFillsHistory:async()=>({source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[]}),getFundingBillsHistory:async()=>({source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[]})};
 const env=credentials?{OKX_LIVE_READONLY_API_KEY:"key",OKX_LIVE_READONLY_SECRET_KEY:"secret",OKX_LIVE_READONLY_PASSPHRASE:"pass",OKX_LIVE_INTERNAL_RPC_SECRET:internalRpcCapability}:{OKX_LIVE_INTERNAL_RPC_SECRET:internalRpcCapability};
 if(legacyCredentials)Object.assign(env,{OKX_LIVE_API_KEY:"legacy-key",OKX_LIVE_SECRET_KEY:"legacy-secret",OKX_LIVE_PASSPHRASE:"legacy-pass"});
 if(legacyCredentialsOnly)Object.assign(env,{OKX_LIVE_API_KEY:"legacy-key",OKX_LIVE_SECRET_KEY:"legacy-secret",OKX_LIVE_PASSPHRASE:"legacy-pass"});
 if(riskPolicy!==null)env.OKX_LIVE_RISK_POLICY_JSON=riskPolicy;
 const handler=createOkxLiveExecutionAccountingHandler({env,authenticateRequest:async()=>auth,ledgerStubFactory:()=>stub,clock:()=>now,signerFactory:options=>({mode:"live",readOnly:true,apiKey:options.apiKey}),clientFactory:({signer})=>({...account,getAccountConfig:async()=>({source:"OKX_LIVE_PRIVATE_READ",mode:"live",readOnly:true,data:[{perm:signer.apiKey==="key"?permission:legacyPermission,uid:signer.apiKey==="key"?accountUid:legacyUid}]})}),
  incrementalPnlSync:async({ledger,clock})=>{state.incrementalCalls=(state.incrementalCalls||0)+1;return {complete:true,streams:["BTC-USDT-SWAP","ETH-USDT-SWAP"].flatMap(instId=>["fills","funding"].map(kind=>({streamKey:"okx_live_"+kind+":"+instId,status:"COMPLETE",pagesCommitted:1,rowsCommitted:0})))};},
  equitySync:async({accountClient,ledger,clock})=>{state.equitySyncCalls+=1;const response=await accountClient.getAccountPositionRisk();const equityUsdt=Number(response.data[0].balData[0].eq);await ledger.recordInitialEquityBaseline({baselineId:"baseline",occurredAt:now,equityUsdt,source:"OKX_LIVE_PRIVATE_READ",sourceRef:String(now)});await ledger.appendEquitySnapshot({eventId:"equity",occurredAt:now,equityUsdt,source:"okx_live_account_position_risk",sourceRef:String(now)+":"+String(now),details:{currency:"USDT",accountingField:"balData.USDT.eq"}});return {appended:true,duplicate:false};},
  pnlSync:async({accountClient,ledger})=>{const streams=[];for(const instId of ["BTC-USDT-SWAP","ETH-USDT-SWAP"]){await accountClient.getFillsHistory({instId,limit:100});await accountClient.getFundingBillsHistory({instId,limit:100});for(const kind of ["fills","funding"]){const streamKey=`okx_live_${kind}:${instId}`;await ledger.commitRealizedPnlImportPage({streamKey,complete:true,page:{data:[]},events:[],cursorBillId:null,baselineHighWaterBillId:"0"});streams.push({streamKey,complete:true,pagesCommitted:1,rowsCommitted:0});}}return {complete:true,streams};}
 });
 return {handler,state,stub,account,env};
}

test("Live accounting status requires reviewer and reports default-off without exposing credentials",async()=>{
 const {handler}=fixture();const r=await handler(new Request("https://preview.invalid/api/live/execution/accounting/status"));const body=await r.json();assert.equal(r.status,200);assert.equal(body.mode,"live");assert.equal(body.readOnly,true);assert.equal(body.writeEnabled,false);assert.equal(body.exchangeOrderWrites,false);assert.equal(body.orderRoutesEnabled,false);assert.equal(body.credentialsPresent,true);assert.equal(body.riskPolicyConfigured,true);assert.equal(body.riskPolicyStatus,"APPROVED_FOR_PREVIEW_VALIDATION");assert.equal(body.riskPolicyExecutable,false);assert.equal(body.riskPolicySummary.maxLossPerTradeUsdt,0.25);assert.equal(body.riskPolicySummary.dailyLossLimitUsdt,1);assert.equal(body.riskPolicySummary.weeklyLossLimitUsdt,2.5);assert.equal(body.riskPolicySummary.maxConcurrentPositions,1);assert.equal(body.riskPolicySummary.maxLeverage,2);assert.equal(JSON.stringify(body).includes("secret"),false);
 const unauth=fixture({auth:null});const denied=await unauth.handler(new Request("https://preview.invalid/api/live/execution/accounting/status"));assert.equal(denied.status,401);
});


test("Live accounting status fails closed when Preview risk policy is missing or altered",async()=>{
 const missing=fixture({riskPolicy:null});const a=await missing.handler(new Request("https://preview.invalid/api/live/execution/accounting/status"));const ab=await a.json();assert.equal(ab.riskPolicyConfigured,false);assert.equal(ab.riskPolicyExecutable,false);
 const altered=JSON.parse(approvedRiskPolicyJson);altered.enabled=true;const invalid=fixture({riskPolicy:JSON.stringify(altered)});const b=await invalid.handler(new Request("https://preview.invalid/api/live/execution/accounting/status"));const bb=await b.json();assert.equal(bb.riskPolicyConfigured,false);assert.equal(bb.riskPolicyDiagnostic,"RISK_POLICY_APPROVAL_OR_SCOPE_INVALID");
});

test("Live accounting sync rejects missing origin or CSRF before touching OKX",async()=>{
 const {handler,state}=fixture();
 const noOrigin=await handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{"content-type":"application/json","x-csrf-token":csrf},body:"{}"}));assert.equal(noOrigin.status,403);assert.equal(state.baseline,null);
 const badCsrf=await handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":"bad"},body:"{}"}));assert.equal(badCsrf.status,403);assert.equal(state.baseline,null);
});

test("Live accounting sync performs only read-only equity and four-stream PnL imports",async()=>{
 const {handler,state}=fixture();const r=await handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));const body=await r.json();assert.equal(r.status,200);assert.equal(body.status,"ACCOUNTING_SYNC_COMPLETE");assert.equal(body.mode,"live");assert.equal(body.readOnly,true);assert.equal(body.writeEnabled,false);assert.equal(body.exchangeOrderWrites,false);assert.equal(body.orderExecution,false);assert.equal(state.baseline.equityUsdt,50);assert.equal(state.streams.size,4);assert.equal(body.completedPnlStreams,4);assert.equal(body.equitySnapshotRecorded,true);
 const second=await handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));
 assert.equal(second.status,200);assert.equal(state.incrementalCalls,1);
});


test("Live accounting sync binds a genuinely empty ledger using only dedicated read-only credentials",async()=>{
 const fresh=fixture({legacyCredentials:false});
 const r=await fresh.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));
 const body=await r.json();assert.equal(r.status,200);assert.equal(body.status,"ACCOUNTING_SYNC_COMPLETE");assert.equal(fresh.state.accountIdentity,"123456789012345678");assert.equal(fresh.state.equitySyncCalls,1);
});

test("Live accounting identity migration still requires legacy comparison for a populated unbound ledger",async()=>{
 const populated=fixture({legacyCredentials:false,initialBaseline:{baselineId:"old",equityUsdt:75,occurredAt:now-1000}});
 const r=await populated.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));
 const body=await r.json();assert.equal(r.status,503);assert.equal(body.diagnosticCode,"LIVE_ACCOUNT_IDENTITY_UNVERIFIED");assert.equal(populated.state.equitySyncCalls,0);assert.equal(populated.state.accountIdentity,null);
});

test("Live accounting sync ignores legacy credentials when dedicated read-only bindings are absent",async()=>{
 const legacy=fixture({credentials:false,legacyCredentialsOnly:true});
 const r=await legacy.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));
 const body=await r.json();assert.equal(r.status,503);assert.equal(body.diagnosticCode,"LIVE_CREDENTIALS_MISSING");assert.equal(legacy.state.equitySyncCalls,0);
});

test("Live accounting sync rejects Trade-enabled keys before equity or PnL reads",async()=>{
 const unsafe=fixture({permission:"read_only,trade"});
 const r=await unsafe.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));
 const body=await r.json();assert.equal(r.status,503);assert.equal(body.diagnosticCode,"LIVE_API_KEY_PERMISSION_NOT_READ_ONLY");assert.equal(unsafe.state.equitySyncCalls,0);assert.equal(unsafe.state.streams.size,0);
});

test("Live accounting sync fails closed without Live credentials or with unsupported body options",async()=>{
 const missing=fixture({credentials:false});const r=await missing.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));assert.equal(r.status,503);
 const invalid=fixture();const bad=await invalid.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:'{"maxPagesPerStream":20}'}));assert.equal(bad.status,400);
});

test("operator STOP route requires reviewer cookie, same-origin CSRF and activates only the durable STOP RPC",async()=>{
 const {handler,state}=fixture();
 const bad=await handler(new Request("https://preview.invalid/api/live/execution/kill-switch/activate",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":"bad",cookie:"__Host-okx_live_reviewer_session=opaque-session"},body:"{}"}));
 assert.equal(bad.status,403);assert.equal(state.stopCalls.length,0);
 const r=await handler(new Request("https://preview.invalid/api/live/execution/kill-switch/activate",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf,cookie:"__Host-okx_live_reviewer_session=opaque-session"},body:JSON.stringify({reason:"OPERATOR_EMERGENCY_STOP"})}));
 const body=await r.json();assert.equal(r.status,200);assert.equal(body.status,"OPERATOR_STOP_ACTIVE");assert.equal(body.writeEnabled,false);assert.equal(body.exchangeOrderWrites,false);
 assert.deepEqual(state.stopCalls,[{sessionSecret:"opaque-session",reason:"OPERATOR_EMERGENCY_STOP"}]);
});

test("Live accounting sync refuses to mix a different OKX account into an existing ledger",async()=>{
 const other=fixture({legacyUid:"999999999999999999",initialBaseline:{baselineId:"old",equityUsdt:75,occurredAt:now-1000}});
 const r=await other.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));
 const body=await r.json();assert.equal(r.status,503);assert.equal(body.diagnosticCode,"LIVE_ACCOUNT_IDENTITY_MISMATCH");assert.equal(other.state.equitySyncCalls,0);assert.equal(other.state.accountIdentity,null);
});

test("Live accounting identity migration requires the legacy ledger account to be read-only",async()=>{
 const unsafe=fixture({legacyPermission:"read_only,trade",initialBaseline:{baselineId:"old",equityUsdt:75,occurredAt:now-1000}});
 const r=await unsafe.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));
 const body=await r.json();assert.equal(r.status,503);assert.equal(body.diagnosticCode,"LIVE_ACCOUNT_IDENTITY_MISMATCH");assert.equal(unsafe.state.equitySyncCalls,0);
});

test("Live accounting sync rejects a dedicated key that differs from the persisted ledger account identity",async()=>{
 const mismatch=fixture({initialAccountIdentity:"999999999999999999"});
 const r=await mismatch.handler(new Request("https://preview.invalid/api/live/execution/accounting/sync",{method:"POST",headers:{origin:"https://preview.invalid","content-type":"application/json","x-csrf-token":csrf},body:"{}"}));
 const body=await r.json();assert.equal(r.status,503);assert.equal(body.diagnosticCode,"LIVE_ACCOUNT_IDENTITY_MISMATCH");assert.equal(mismatch.state.equitySyncCalls,0);
});
