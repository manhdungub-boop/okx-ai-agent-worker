import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import {
  createOkxDemoExecutionLedgerRpcClass,
  getOkxDemoExecutionLedgerStub,
  okxDemoExecutionObjectName
} from "../src/okx-demo-execution-durable-object.js";

test("execution scope maps deterministically to one stable non-secret DO name",()=>{
 assert.equal(okxDemoExecutionObjectName("demo-scope-1"),"okx-demo-execution-v1:demo-scope-1");
 assert.equal(okxDemoExecutionObjectName("demo-scope-1"),okxDemoExecutionObjectName("demo-scope-1"));
 assert.throws(()=>okxDemoExecutionObjectName(""),/INVALID_EXECUTION_SCOPE/);
});

test("all callers for a configured account scope resolve the same Durable Object stub",()=>{
 const names=[];
 const stub={kind:"single-scope"};
 const namespace={
  idFromName(name){names.push(name);return "id:"+name;},
  get(id){assert.equal(id,"id:okx-demo-execution-v1:scope-a");return stub;}
 };
 const env={OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-a",OKX_DEMO_EXECUTION_LEDGER:namespace};
 assert.equal(getOkxDemoExecutionLedgerStub(env),stub);
 assert.equal(getOkxDemoExecutionLedgerStub(env),stub);
 assert.deepEqual(names,["okx-demo-execution-v1:scope-a","okx-demo-execution-v1:scope-a"]);
 assert.throws(()=>getOkxDemoExecutionLedgerStub({}),/EXECUTION_LEDGER_BINDING_REQUIRED/);
});


test("RPC adapter schedules a durable alarm after a submission claim",async()=>{
 const alarms=[];
 class Base { constructor(){} }
 class Ledger {
  constructor(){ }
  claimSubmission(){return {claimed:true};}
  getNextReconciliationAt(){return Date.now()+5000;}
 }
 const ctx={storage:{
  async setAlarm(value){alarms.push(value);},
  async deleteAlarm(){alarms.push("deleted");}
 }};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc(ctx,{OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-alarm"});
 const result=await instance.claimSubmission({intentId:"i"});
 assert.deepEqual(result,{claimed:true});
 assert.equal(alarms.length,1);
 assert.equal(typeof alarms[0],"number");
 assert.ok(alarms[0]>Date.now());
});


test("alarm freezes due intents when Demo credentials are unavailable and applies retry backoff",async()=>{
 const calls=[],alarms=[];
 class Base { constructor(){} }
 class Ledger {
  constructor(){}
  listReconciliationCandidates(input){calls.push(["list",input]);return [{intentId:"intent-a"}];}
  freezeScope(input){calls.push(["freeze",input]);return {frozen:true};}
  deferReconciliation(input){calls.push(["defer",input]);return {nextReconcileAt:input.now+input.retryAfterMs};}
  getNextReconciliationAt(){return Date.now()+30000;}
 }
 const ctx={storage:{async setAlarm(value){alarms.push(value);},async deleteAlarm(){}}};
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc(ctx,{OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-alarm"});
 await instance.alarm();
 assert.equal(calls.some(x=>x[0]==="freeze"&&x[1].reason==="MONITOR_FAILED"),true);
 assert.equal(calls.some(x=>x[0]==="defer"&&x[1].retryAfterMs===30000),true);
 assert.equal(alarms.length,1);
});


test("approval RPC fails closed when Google OIDC is not configured",async()=>{
 const calls=[];
 class Base {constructor(){}}
 class Ledger {constructor(){} approveIntent(input){calls.push(input);return {approved:true};} rejectIntent(input){calls.push(input);return {rejected:true};}}
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger);
 const instance=new Rpc({storage:{}},{OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-no-access"});
 await assert.rejects(()=>instance.approveIntent({intentId:"i",idToken:"forged",reviewer:"attacker"}),/GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED/);
 assert.equal(calls.length,0);
});

test("RPC adapter fixes the scope from trusted Worker environment and delegates only ledger methods",async()=>{
 const calls=[];
 class Base { constructor(ctx,env){calls.push(["base",ctx,env]);} }
 class Ledger {
  constructor(ctx,config){calls.push(["ledger",ctx,config]);}
  createIntent(x){calls.push(["createIntent",x]);return {ok:true};}
  approveIntent(x){calls.push(["approveIntent",x]);return {approved:true};}
  rejectIntent(x){calls.push(["rejectIntent",x]);return {rejected:true};}
  claimSubmission(x){calls.push(["claimSubmission",x]);return {claimed:true};}
  recordSubmissionOutcome(x){calls.push(["outcome",x]);return {ok:true};}
  recordReconciliation(x){calls.push(["reconcile",x]);return {ok:true};}
  freezeScope(x){calls.push(["freeze",x]);return {frozen:true};}
  deferReconciliation(x){calls.push(["defer",x]);return {nextReconcileAt:2};}
  getNextReconciliationAt(){return null;}
  recoverAbandonedSubmissions(x){calls.push(["recover",x]);return 1;}
  listReconciliationCandidates(x){calls.push(["listDue",x]);return [{intentId:"i"}];}
  getIntent(x){return x;}
  getEvents(x){return [x];}
  getReconciliations(x){return [{observationId:x}];}
  getFreeze(){return {frozen:false};}
 }
 const ctx={storage:"sqlite"},env={OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-b",GOOGLE_OAUTH_CLIENT_ID:"okx-preview-client-id.apps.googleusercontent.com",GOOGLE_REVIEWER_SUBJECTS:"verified-subject"};
 const googleFactory=({clientId,allowedSubjects})=>{
  assert.equal(clientId,"okx-preview-client-id.apps.googleusercontent.com");
  assert.deepEqual(allowedSubjects,["verified-subject"]);
  return async request=>{
   assert.equal(request.headers.get("Authorization"),"Bearer verified-test-token");
   return {subject:"verified-subject",roles:["reviewer"]};
  };
 };
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger,googleFactory);
 const instance=new Rpc(ctx,env);
 assert.deepEqual(calls[0],["base",ctx,env]);
 assert.equal(calls[1][0],"ledger");
 assert.equal(calls[1][1],ctx);
 assert.equal(calls[1][2].scopeId,"scope-b");
 assert.equal(calls[1][2].cryptoProvider,globalThis.crypto);
 assert.equal(calls[1][2].approvalAuthority.capability,"trusted-reviewer-boundary");
 assert.deepEqual(await instance.createIntent({intentId:"i"}),{ok:true});
 assert.deepEqual(await instance.approveIntent({intentId:"i",idToken:"verified-test-token",reviewer:"spoofed@example.test"}),{approved:true});
 assert.deepEqual(await instance.rejectIntent({intentId:"i",idToken:"verified-test-token",reviewer:"spoofed@example.test"}),{rejected:true});
 assert.equal(calls.find(x=>x[0]==="approveIntent")[1].reviewer,"verified-subject");
 assert.equal(calls.find(x=>x[0]==="rejectIntent")[1].reviewer,"verified-subject");
 assert.equal(calls.find(x=>x[0]==="approveIntent")[1].authority.capability,"trusted-reviewer-boundary");
 assert.deepEqual(await instance.claimSubmission({intentId:"i"}),{claimed:true});
 assert.equal(await instance.recoverAbandonedSubmissions({now:1}),1);
 assert.deepEqual(await instance.listReconciliationCandidates({now:1}),[{intentId:"i"}]);
 assert.deepEqual(await instance.freezeScope({intentId:"i",reason:"MONITOR_FAILED"}),{frozen:true});
 assert.deepEqual(await instance.deferReconciliation({intentId:"i",reason:"ORDER_LOOKUP_NOT_FOUND"}),{nextReconcileAt:2});
 assert.equal(await instance.getIntent("i"),"i");
 assert.deepEqual(await instance.getEvents("i"),["i"]);
 assert.deepEqual(await instance.getReconciliations("i"),[{observationId:"i"}]);
 assert.deepEqual(await instance.getFreeze(),{frozen:false});
 assert.throws(()=>new Rpc(ctx,{}),/INVALID_EXECUTION_SCOPE/);
});


test("Durable Object alarm freezes and retries a due intent using the real SQLite execution ledger",async()=>{
 const db=new DatabaseSync(":memory:");
 const alarms=[];
 const storage={
  sql:{exec(query,...bindings){
   const statement=db.prepare(query);
   if(/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query)) return {toArray:()=>statement.all(...bindings)};
   statement.run(...bindings);
   return {toArray:()=>[]};
  }},
  transactionSync(callback){
   db.exec("BEGIN IMMEDIATE");
   try{const value=callback();db.exec("COMMIT");return value;}
   catch(error){db.exec("ROLLBACK");throw error;}
  },
  async setAlarm(value){alarms.push(value);},
  async deleteAlarm(){alarms.push("deleted");}
 };
 const ctx={storage};
 const now=Date.now();
 const policy={maxAggregateExposureUsdt:50,maxConcurrentPositions:3,maxSnapshotAgeMs:10000};
 const orderBody={
  instId:"BTC-USDT-SWAP",tdMode:"isolated",clOrdId:"cl-do-sqlite-1",
  side:"buy",ordType:"limit",px:"20000",sz:"1",
  attachAlgoOrds:[{attachAlgoClOrdId:"algo-do-sqlite-1",tpTriggerPx:"22000",
   tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"19000",
   slTriggerPxType:"mark",slOrdPx:"-1"}]
 };
 const proposal={
  mode:"demo",product:"SWAP",marginMode:"isolated",orderType:"limit",direction:"long",
  accountScopeId:"scope-do-sqlite",instrumentId:"BTC-USDT-SWAP",notionalUsdt:20,
  contractValue:"0.0001",clientOrderId:"cl-do-sqlite-1",algoClientOrderId:"algo-do-sqlite-1",
  positionMode:"net_mode",posSide:"net",side:"long",sz:"1",px:"20000",
  tpTriggerPx:"22000",slTriggerPx:"19000",triggerPxType:"mark",
  orderBodyJson:JSON.stringify(orderBody)
 };
 const env={
  OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_EXECUTION_SCOPE_ID:"scope-do-sqlite",
  GOOGLE_OAUTH_CLIENT_ID:"preview-reviewer.apps.googleusercontent.com",
  GOOGLE_REVIEWER_SUBJECTS:"reviewer-subject"
 };
 const googleFactory=({clientId,allowedSubjects})=>{
  assert.equal(clientId,env.GOOGLE_OAUTH_CLIENT_ID);
  assert.deepEqual(allowedSubjects,["reviewer-subject"]);
  return async request=>{
   assert.equal(request.headers.get("Authorization"),"Bearer verified-token");
   return {subject:"reviewer-subject",roles:["reviewer"]};
  };
 };
 class DurableObjectBase {constructor(){}}
 const Rpc=createOkxDemoExecutionLedgerRpcClass(DurableObjectBase,undefined,googleFactory);
 const instance=new Rpc(ctx,env);
 try{
  const created=await instance.createIntent({
   intentId:"intent-do-sqlite",proposal,
   riskDecision:{approved:true,policy,snapshot:{observedAt:now,openPositions:[]}},
   now,expiresAt:now+60000
  });
  assert.equal(created.state,"AWAITING_APPROVAL");
  await instance.approveIntent({
   intentId:"intent-do-sqlite",fingerprint:created.fingerprint,
   confirmationPhrase:"APPROVE intent-do-sqlite",idToken:"verified-token",now:now+1
  });
  await instance.claimSubmission({
   intentId:"intent-do-sqlite",fingerprint:created.fingerprint,
   reconciledState:{observedAt:now+2,openPositions:[]},policy,now:now+2
  });
  await instance.recordSubmissionOutcome({intentId:"intent-do-sqlite",outcome:"UNKNOWN",now:now+3});
  assert.equal(instance.ledger.getIntent("intent-do-sqlite").state,"UNKNOWN");
  storage.sql.exec("UPDATE okx_demo_execution_intents SET next_reconcile_at=? WHERE intent_id=?",
   Date.now()-1,"intent-do-sqlite");
  await instance.alarm();
  assert.equal((await instance.getFreeze()).frozen,true);
  const events=await instance.getEvents("intent-do-sqlite");
  assert.equal(events.some(event=>event.event_type==="SCOPE_FROZEN"),true);
  assert.equal(events.some(event=>event.event_type==="RECONCILIATION_DEFERRED"),true);
  assert.equal(alarms.some(value=>typeof value==="number"&&value>Date.now()),true);
 }finally{
  db.close();
 }
});


test("Durable Object persists OAuth transactions, rate limits starts, and verifies reviewer sessions",async()=>{
 const db=new DatabaseSync(":memory:");
 const storage={
  sql:{exec(query,...bindings){
   const statement=db.prepare(query);
   if(/^\s*(SELECT|PRAGMA|WITH)\b/i.test(query))return {toArray:()=>statement.all(...bindings)};
   statement.run(...bindings);return {toArray:()=>[]};
  }},
  transactionSync(callback){db.exec("BEGIN IMMEDIATE");try{const value=callback();db.exec("COMMIT");return value;}catch(error){db.exec("ROLLBACK");throw error;}},
  async setAlarm(){},async deleteAlarm(){}
 };
 const calls=[],now=1800000000000,sessionSecret="s".repeat(43);
 class Base {constructor(){}}
 class Ledger {
  constructor(){}
  approveIntent(input){calls.push(input);return {approved:true,reviewer:input.reviewer};}
  rejectIntent(input){calls.push(input);return {rejected:true,reviewer:input.reviewer};}
 }
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger,()=>null,()=>now);
 const env={OKX_DEMO_OAUTH_SCOPE_ID:"oauth-scope",GOOGLE_REVIEWER_SUBJECTS:"reviewer-subject"};
 const instance=new Rpc({storage},env);
 const stateHash="a".repeat(64),cookieHash="b".repeat(64);
 await instance.createOAuthTransaction({stateHash,cookieHash,nonce:"nonce-value-123456",
  codeVerifier:"v".repeat(43),redirectUri:"https://preview.example.test/auth/google/callback",
  now,expiresAt:now+300000});
 assert.equal(await instance.consumeOAuthTransaction({stateHash,cookieHash:"c".repeat(64),now}),null);
 const consumed=await instance.consumeOAuthTransaction({stateHash,cookieHash,now});
 assert.equal(consumed.nonce,"nonce-value-123456");
 assert.equal(await instance.consumeOAuthTransaction({stateHash,cookieHash,now}),null);
 const bucket="d".repeat(64);
 for(let i=0;i<5;i++)assert.equal((await instance.admitOAuthStart({now:now+i,bucket})).allowed,true);
 assert.equal((await instance.admitOAuthStart({now:now+6,bucket})).allowed,false);
 const digest=await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode("okx-google-reviewer-session:v1:"+sessionSecret));
 const sessionHash=[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
 await instance.createReviewerSession({sessionHash,subject:"reviewer-subject",createdAt:now,now,
  absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000});
 assert.equal((await instance.resolveReviewerSession({sessionHash,now:now+1000})).subject,"reviewer-subject");
 const touched=await instance.touchReviewerSession({sessionHash});
 assert.ok(touched.idleExpiresAt>=now+1800000);
 const approved=await instance.approveIntent({intentId:"intent-session",fingerprint:"a".repeat(64),
  confirmationPhrase:"APPROVE intent-session",sessionSecret});
 assert.deepEqual(approved,{approved:true,reviewer:"reviewer-subject"});
 assert.equal(calls.length,1);
 await instance.revokeReviewerSession({sessionHash,now:now+2000});
 assert.equal(await instance.resolveReviewerSession({sessionHash,now:now+3000}),null);
 db.close();
});

test("Durable Object retains the stable account execution scope inside OAuth-only namespace instances",()=>{
 const names=[];
 class Base {constructor(){}}
 class Ledger {constructor(ctx,config){names.push(config.scopeId);}}
 const Rpc=createOkxDemoExecutionLedgerRpcClass(Base,Ledger,()=>null);
 new Rpc({},{
  OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_EXECUTION_SCOPE_ID:"execution-scope",
  OKX_DEMO_OAUTH_SCOPE_ID:"oauth-scope"
 });
 new Rpc({},{
  OKX_DEMO_EXECUTION_ENABLED:"true",
  OKX_DEMO_EXECUTION_SCOPE_ID:"execution-scope",
  OKX_DEMO_OAUTH_SCOPE_ID:"oauth-scope"
 });
 assert.deepEqual(names,["execution-scope","execution-scope"]);
});
