import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createOkxDemoExecutionRuntime } from "../src/okx-demo-execution-runtime.js";

function oauthEnv(overrides={}) {
 return {
  OKX_DEMO_MODE:"demo",
  OKX_DEMO_EXECUTION_ENABLED:"true",
  OKX_DEMO_EXECUTION_SCOPE_ID:"execution-test-scope",
  OKX_DEMO_ORDER_WRITES_ENABLED:"false",
  OKX_DEMO_OAUTH_SCOPE_ID:"oauth-test-scope",
  OKX_DEMO_PREVIEW_ORIGIN:"https://preview.invalid",
  GOOGLE_REVIEWER_SUBJECTS:"reviewer-subject",
  GOOGLE_OAUTH_CLIENT_ID:"preview-reviewer.apps.googleusercontent.com",
  GOOGLE_OAUTH_CLIENT_SECRET:"test-client-secret",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){assert.ok(["okx-demo-execution-v1:execution-test-scope","okx-demo-execution-v1:oauth-test-scope"].includes(name));return name;},
   get(id){assert.ok(["okx-demo-execution-v1:execution-test-scope","okx-demo-execution-v1:oauth-test-scope"].includes(id));return {
    async resolveReviewerSession(){return null;},async touchReviewerSession(){return null;},
    async admitOAuthStart(){return {allowed:true,retryAt:Date.now()+60000};},
    async createOAuthTransaction(){return {created:true};},async consumeOAuthTransaction(){return null;},
    async createReviewerSession(){return {created:true};},async revokeReviewerSession(){return {revoked:true};}
   };}
  },
  ...overrides
 };
}

test("Preview runtime serves reviewer auth while order writes remain disabled",async()=>{
 const handle=await createOkxDemoExecutionRuntime({env:oauthEnv()});
 const session=await handle(new Request("https://preview.invalid/auth/session"));
 assert.equal(session.status,200);
 assert.deepEqual(await session.json(),{authenticated:false});
 const execution=await handle(new Request("https://preview.invalid/api/demo/execution/health"));
 assert.equal(execution.status,404);
 const backtest=await handle(new Request("https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP"));
 assert.equal(backtest.status,401);
 assert.deepEqual(await backtest.json(),{error:"REVIEWER_AUTHENTICATION_REQUIRED"});
});

test("Preview session and protected-route checks remain available without OAuth secrets while OAuth stays closed",async()=>{
 const env=oauthEnv({GOOGLE_OAUTH_CLIENT_ID:"",GOOGLE_OAUTH_CLIENT_SECRET:""});
 const handle=await createOkxDemoExecutionRuntime({env});
 const session=await handle(new Request("https://preview.invalid/auth/session"));
 assert.equal(session.status,200);
 assert.deepEqual(await session.json(),{authenticated:false});
 const account=await handle(new Request("https://preview.invalid/api/demo/account/health"));
 assert.equal(account.status,401);
 assert.deepEqual(await account.json(),{error:"REVIEWER_AUTHENTICATION_REQUIRED"});
 const backtest=await handle(new Request("https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP"));
 assert.equal(backtest.status,401);
 assert.deepEqual(await backtest.json(),{error:"REVIEWER_AUTHENTICATION_REQUIRED"});
 const oauth=await handle(new Request("https://preview.invalid/auth/google/start"));
 assert.equal(oauth.status,503);
 assert.deepEqual(await oauth.json(),{error:"OAUTH_UNAVAILABLE"});
});

test("Preview runtime refuses incomplete Demo credentials before network access when both flags are enabled",async()=>{
 let touched=0;
 await assert.rejects(()=>createOkxDemoExecutionRuntime({
  env:oauthEnv({OKX_DEMO_ORDER_WRITES_ENABLED:"true"}),
  fetchImpl:async()=>{touched++;throw new Error("NETWORK_SHOULD_NOT_RUN");},
  cryptoProvider:globalThis.crypto
 }),/PREVIEW_EXECUTION_CONFIGURATION_REQUIRED/);
 assert.equal(touched,0);
});

test("OAuth-only Preview runtime uses the dedicated OAuth scope instead of the execution ledger scope",async()=>{
 const env=oauthEnv({
  OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_EXECUTION_SCOPE_ID:"execution-test-scope",
  OKX_DEMO_OAUTH_SCOPE_ID:"oauth-test-scope",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){assert.ok(["okx-demo-execution-v1:oauth-test-scope","okx-demo-execution-v1:execution-test-scope"].includes(name));return name;},
   get(id){assert.ok(["okx-demo-execution-v1:oauth-test-scope","okx-demo-execution-v1:execution-test-scope"].includes(id));return {
    async resolveReviewerSession(){return null;},async touchReviewerSession(){return null;},
    async admitOAuthStart(){return {allowed:true,retryAt:Date.now()+60000};},
    async createOAuthTransaction(){return {created:true};},async consumeOAuthTransaction(){return null;},
    async createReviewerSession(){return {created:true};},async revokeReviewerSession(){return {revoked:true};}
   };}
  }
 });
 const handle=await createOkxDemoExecutionRuntime({env});
 const response=await handle(new Request("https://preview.invalid/auth/session"));
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{authenticated:false});
});

test("read-only account health requires a reviewer session and performs no exchange calls when unauthenticated",async()=>{
 const calls=[];
 const env=oauthEnv({
  OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_API_KEY:"demo-key",OKX_DEMO_SECRET_KEY:"demo-secret",OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(){return "oauth-object-id";},
   get(){return {async createOAuthTransaction(){return {created:true};},async consumeOAuthTransaction(){return null;},async createReviewerSession(){return {created:true};},async resolveReviewerSession(){return null;},async revokeReviewerSession(){return {revoked:true};},async admitOAuthStart(){return {allowed:true,retryAt:Date.now()+60000};},async touchReviewerSession(){return null;}};}
  }
 });
 const handle=await createOkxDemoExecutionRuntime({
  env,cryptoProvider:webcrypto,clock:()=>1800000000000,
  fetchImpl:async()=>{calls.push("network");throw new Error("NETWORK_SHOULD_NOT_RUN");}
 });
 const response=await handle(new Request("https://preview.invalid/api/demo/account/health"));
 assert.equal(response.status,401);
 assert.deepEqual(await response.json(),{error:"REVIEWER_AUTHENTICATION_REQUIRED"});
 assert.deepEqual(calls,[]);
});

test("read-only risk diagnostics run with order writes disabled and make no instrument lookups for an empty account",async()=>{
 const now=1800000000000,sessionSecret="r".repeat(43);
 const session={subject:"reviewer-subject",absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000};
 const calls=[];
 const ledger={
  async resolveReviewerSession(){return session;},async touchReviewerSession(){return session;},
  async createOAuthTransaction(){return {created:true};},async consumeOAuthTransaction(){return null;},
  async createReviewerSession(){return {created:true};},async revokeReviewerSession(){return {revoked:true};},
  async admitOAuthStart(){return {allowed:true,retryAt:now+60000};},
  baseline:null,
  async getInitialEquityBaseline(){return this.baseline;},
  async recordInitialEquityBaseline(input){this.baseline=input;return input;},
  async appendEquitySnapshot(input){this.snapshot=input;return input;},
  async getImportCheckpoint(){return {complete:true,baselineHighWaterBillId:"0"};},
  async commitRealizedPnlImportPage(){return {appended:0,duplicates:0};},
  async beginIncrementalRefresh(){},
  async getIncrementalRefreshState(){return {status:"COMPLETE",targetHighWaterBillId:"0"};},
  async commitIncrementalPnlRefreshPage(){},
  async getRiskMetrics(input){
   assert.equal(input.initialEquityUsdt,100);
   return {readOnly:true,source:"OKX_DEMO_DURABLE_STRATEGY_LEDGER",currentEquityUsdt:100,
    equitySnapshotAt:now,dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0};
  }
 };
 const oauthLedger={
  async resolveReviewerSession(){return session;},async touchReviewerSession(){return session;},
  async createOAuthTransaction(){return {created:true};},async consumeOAuthTransaction(){return null;},
  async createReviewerSession(){return {created:true};},async revokeReviewerSession(){return {revoked:true};},
  async admitOAuthStart(){return {allowed:true,retryAt:now+60000};}
 };
 const env=oauthEnv({
  OKX_DEMO_EXECUTION_ENABLED:"false",OKX_DEMO_ORDER_WRITES_ENABLED:"false",
  OKX_DEMO_API_KEY:"demo-key",OKX_DEMO_SECRET_KEY:"demo-secret",OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){assert.ok(["okx-demo-execution-v1:oauth-test-scope","okx-demo-execution-v1:execution-test-scope"].includes(name));return name;},
   get(id){return id.endsWith("oauth-test-scope")?oauthLedger:ledger;}
  }
 });
 const responses={
  "/api/v5/account/account-position-risk?instType=SWAP":[{ts:String(now-1000),balData:[{ccy:"USDT",eq:"100"}],posData:[]}],
  "/api/v5/account/positions?instType=SWAP&instId=BTC-USDT-SWAP,ETH-USDT-SWAP":[],
  "/api/v5/account/config":[{acctLv:"2",posMode:"long_short_mode"}]
 };
 const fetchImpl=async(url,init)=>{
  const parsed=new URL(url),path=parsed.pathname+parsed.search;
  calls.push({path,method:init.method});
  assert.equal(init.method,"GET");
  assert.equal(init.headers["x-simulated-trading"],"1");
  assert.equal(init.redirect,"manual");
  assert.ok(Object.hasOwn(responses,path),path);
  return new Response(JSON.stringify({code:"0",data:responses[path]}),{status:200,headers:{"content-type":"application/json"}});
 };
 const handle=await createOkxDemoExecutionRuntime({env,fetchImpl,cryptoProvider:webcrypto,clock:()=>now});
 const denied=await handle(new Request("https://preview.invalid/api/demo/risk/diagnostics"));
 assert.equal(denied.status,401);
 assert.deepEqual(calls,[]);
 const response=await handle(new Request("https://preview.invalid/api/demo/risk/diagnostics",{
  headers:{cookie:"__Host-okx_reviewer_session="+sessionSecret}
 }));
 assert.equal(response.status,200);
 const body=await response.json();
 assert.deepEqual(body,{
  status:"OK",mode:"demo",source:"OKX_DEMO_RECONCILIATION",readOnly:true,exchangeOrderWrites:false,
  equityUsdt:100,positionMode:"long_short_mode",openPositionCount:0,totalExposureUsdt:0,usedMarginUsdt:0,
  dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0,
  accountSnapshotTimestamp:now-1000,reconciledAt:now
 });
 assert.equal(calls.length,4);
 assert.ok(calls.every(call=>call.method==="GET"));
 assert.equal(ledger.baseline.equityUsdt,100);
 assert.equal(ledger.baseline.source,"OKX_DEMO_PRIVATE_REST");
 assert.equal(ledger.snapshot.equityUsdt,100);
 assert.equal(Object.hasOwn(oauthLedger,"baseline"),false);
});

test("authenticated read-only account health verifies Demo private REST without exposing balances or enabling writes",async()=>{
 const calls=[],now=1800000000000,sessionSecret="s".repeat(43);
 const session={subject:"reviewer-subject",absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000};
 const env=oauthEnv({
  OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_API_KEY:"demo-key",OKX_DEMO_SECRET_KEY:"demo-secret",OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){assert.ok(["okx-demo-execution-v1:oauth-test-scope","okx-demo-execution-v1:execution-test-scope"].includes(name));return name;},
   get(){return {
    async createOAuthTransaction(){return {created:true};},async consumeOAuthTransaction(){return null;},
    async createReviewerSession(){return {created:true};},async resolveReviewerSession(input){assert.match(input.sessionHash,/^[a-f0-9]{64}$/);return session;},
    async revokeReviewerSession(){return {revoked:true};},async admitOAuthStart(){return {allowed:true,retryAt:now+60000};},async touchReviewerSession(){return session;}
   };}
  }
 });
 const responses={
  "/api/v5/account/config":[{acctLv:"2",posMode:"net_mode"}],
  "/api/v5/account/balance":[{details:[{ccy:"USDT",eq:"100"}]}],
  "/api/v5/account/positions?instType=SWAP&instId=BTC-USDT-SWAP,ETH-USDT-SWAP":[],
  "/api/v5/account/account-position-risk?instType=SWAP":[{balData:[],posData:[],ts:String(now)}]
 };
 const fetchImpl=async(url,init)=>{
  const parsed=new URL(url),path=parsed.pathname+parsed.search;
  calls.push({path,method:init.method,simulated:init.headers["x-simulated-trading"]});
  assert.equal(init.method,"GET");
  assert.equal(init.headers["x-simulated-trading"],"1");
  assert.equal(init.redirect,"manual");
  return new Response(JSON.stringify({code:"0",data:responses[path]}),{
   status:200,headers:{"content-type":"application/json"}
  });
 };
 const handle=await createOkxDemoExecutionRuntime({env,fetchImpl,cryptoProvider:webcrypto,clock:()=>now});
 const response=await handle(new Request("https://preview.invalid/api/demo/account/health",{
  headers:{cookie:"__Host-okx_reviewer_session="+sessionSecret}
 }));
 assert.equal(response.status,200);
 const body=await response.json();
 assert.deepEqual(body,{
  status:"OK",mode:"demo",readOnly:true,exchangeOrderWrites:false,observedAt:now,
  positionMode:"net_mode",balanceAssetCount:1,positionsCount:0,riskPositionCount:0
 });
 assert.equal(JSON.stringify(body).includes("100"),false);
 assert.equal(calls.length,4);
 assert.deepEqual(calls.map(x=>x.path).sort(),Object.keys(responses).sort());
});
