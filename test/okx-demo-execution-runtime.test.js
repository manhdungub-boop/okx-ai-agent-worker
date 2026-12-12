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
   idFromName(name){assert.equal(name,"okx-demo-execution-v1:execution-test-scope");return "object-id";},
   get(id){assert.equal(id,"object-id");return {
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
   idFromName(name){assert.equal(name,"okx-demo-execution-v1:oauth-test-scope");return "oauth-object-id";},
   get(id){assert.equal(id,"oauth-object-id");return {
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

test("authenticated read-only account health verifies Demo private REST without exposing balances or enabling writes",async()=>{
 const calls=[],now=1800000000000,sessionSecret="s".repeat(43);
 const session={subject:"reviewer-subject",absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000};
 const env=oauthEnv({
  OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_API_KEY:"demo-key",OKX_DEMO_SECRET_KEY:"demo-secret",OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){assert.equal(name,"okx-demo-execution-v1:oauth-test-scope");return "oauth-object-id";},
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
  assert.equal(init.redirect,"error");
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


test("authenticated account health returns only a safe diagnostic code for an OKX API rejection",async()=>{
 const calls=[],now=1800000000000,sessionSecret="s".repeat(43);
 const session={subject:"reviewer-subject",absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000};
 const env=oauthEnv({
  OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_API_KEY:"demo-key",OKX_DEMO_SECRET_KEY:"demo-secret",OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){assert.equal(name,"okx-demo-execution-v1:oauth-test-scope");return "oauth-object-id";},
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
  assert.equal(init.redirect,"error");
  if(path==="/api/v5/account/config")return new Response(JSON.stringify({code:"50101",msg:"SENSITIVE_UPSTREAM_MESSAGE_MUST_NOT_LEAK",data:[]}),{
   status:200,headers:{"content-type":"application/json"}
  });
  return new Response(JSON.stringify({code:"0",data:responses[path]}),{
   status:200,headers:{"content-type":"application/json"}
  });
 };
 const handle=await createOkxDemoExecutionRuntime({env,fetchImpl,cryptoProvider:webcrypto,clock:()=>now});
 const response=await handle(new Request("https://preview.invalid/api/demo/account/health",{
  headers:{cookie:"__Host-okx_reviewer_session="+sessionSecret}
 }));
 assert.equal(response.status,503);
 const body=await response.json();
 assert.deepEqual(body,{error:"DEMO_ACCOUNT_READ_UNAVAILABLE",diagnosticCode:"OKX_DEMO_API_CODE_50101"});
 assert.equal(JSON.stringify(body).includes("SENSITIVE_UPSTREAM_MESSAGE_MUST_NOT_LEAK"),false);
 assert.equal(JSON.stringify(body).includes("demo-secret"),false);
 assert.equal(calls.length,4);
 assert.deepEqual(calls.map(x=>x.path).sort(),Object.keys(responses).sort());
});


test("authenticated account health preserves the POSITIONS stage for a Demo fetch transport failure",async()=>{
 const calls=[],now=1800000000000,sessionSecret="s".repeat(43);
 const session={subject:"reviewer-subject",absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000};
 const env=oauthEnv({
  OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_API_KEY:"demo-key",OKX_DEMO_SECRET_KEY:"demo-secret",OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){assert.equal(name,"okx-demo-execution-v1:oauth-test-scope");return "oauth-object-id";},
   get(){return {
    async createOAuthTransaction(){return {created:true};},async consumeOAuthTransaction(){return null;},
    async createReviewerSession(){return {created:true};},async resolveReviewerSession(input){
     assert.match(input.sessionHash,/^[a-f0-9]{64}$/);return session;
    },
    async revokeReviewerSession(){return {revoked:true};},
    async admitOAuthStart(){return {allowed:true,retryAt:now+60000};},
    async touchReviewerSession(){return session;}
   };}
  }
 });
 const positionsPath="/api/v5/account/positions?instType=SWAP&instId=BTC-USDT-SWAP,ETH-USDT-SWAP";
 const responses={
  "/api/v5/account/config":[{acctLv:"2",posMode:"net_mode"}],
  "/api/v5/account/balance":[{details:[{ccy:"USDT",eq:"100"}]}],
  "/api/v5/account/account-position-risk?instType=SWAP":[{balData:[],posData:[],ts:String(now)}]
 };
 const fetchImpl=async(url,init)=>{
  const parsed=new URL(url),path=parsed.pathname+parsed.search;
  calls.push(path);
  assert.equal(init.method,"GET");
  assert.equal(init.headers["x-simulated-trading"],"1");
  assert.equal(init.redirect,"error");
  if(path===positionsPath)throw new TypeError("fetch failed");
  return new Response(JSON.stringify({code:"0",data:responses[path]}),{
   status:200,headers:{"content-type":"application/json"}
  });
 };
 const handle=await createOkxDemoExecutionRuntime({env,fetchImpl,cryptoProvider:webcrypto,clock:()=>now});
 const response=await handle(new Request("https://preview.invalid/api/demo/account/health",{
  headers:{cookie:"__Host-okx_reviewer_session="+sessionSecret}
 }));
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{
  error:"DEMO_ACCOUNT_READ_UNAVAILABLE",
  diagnosticCode:"OKX_DEMO_POSITIONS_FETCH_TYPE_ERROR"
 });
 assert.equal(calls.length,4);
 assert.ok(calls.includes(positionsPath));
 assert.equal(JSON.stringify(await response.clone().json()).includes("fetch failed"),false);
});


// The Preview integration fixture follows the observed OKX REST host.
test("authenticated Reviewer reaches the read-only backtest through the Preview runtime",async()=>{
 const now=1800000000000,sessionSecret="s".repeat(43),calls=[];
 const session={subject:"reviewer-subject",absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000};
 const env=oauthEnv({
  OKX_DEMO_EXECUTION_ENABLED:"false",
  OKX_DEMO_ORDER_WRITES_ENABLED:"false",
  OKX_DEMO_EXECUTION_LEDGER:{
   idFromName(name){assert.equal(name,"okx-demo-execution-v1:oauth-test-scope");return "oauth-object-id";},
   get(){return {
    async createOAuthTransaction(){return {created:true};},
    async consumeOAuthTransaction(){return null;},
    async createReviewerSession(){return {created:true};},
    async resolveReviewerSession(input){
     assert.match(input.sessionHash,/^[a-f0-9]{64}$/);
     return session;
    },
    async touchReviewerSession(){return session;},
    async revokeReviewerSession(){return {revoked:true};},
    async admitOAuthStart(){return {allowed:true,retryAt:now+60000};}
   };}
  }
 });
 function candleRows(start,count){
  const rows=[];let prior=50000;
  for(let i=0;i<start;i++)prior=50000+i*0.03+150*Math.sin(i/12);
  for(let i=0;i<count;i++){
   const index=start+i,close=50000+index*0.03+150*Math.sin(index/12);
   const open=prior,high=Math.max(open,close)+25,low=Math.min(open,close)-25;
   const ts=now-(600-index)*300000;
   rows.push([String(ts),String(open),String(high),String(low),String(close),"100","1","1","1"]);
   prior=close;
  }
  return rows.reverse();
 }
 let page=0,previousCursor=null;
 const fetchImpl=async(url,init)=>{
  const parsed=new URL(url);
  calls.push({path:parsed.pathname+parsed.search,method:init.method,headers:init.headers});
  assert.equal(parsed.origin,"https://openapi.okx.com");
  assert.equal(init.method,"GET");
  assert.equal(init.redirect,"manual");
  assert.equal("authorization" in init.headers,false);
  assert.equal("OK-ACCESS-KEY" in init.headers,false);
  let data;
  if(parsed.pathname==="/api/v5/market/history-candles"){
   assert.equal(parsed.searchParams.get("instId"),"BTC-USDT-SWAP");
   assert.equal(parsed.searchParams.get("bar"),"5m");
   assert.equal(parsed.searchParams.get("limit"),"100");
   const after=parsed.searchParams.get("after");
   assert.equal(after,previousCursor);
   data=candleRows(500-page*100,100);
   previousCursor=String(now-(600-(500-page*100))*300000);
   page++;
  }else if(parsed.pathname==="/api/v5/public/instruments"){
   data=[{instType:"SWAP",instId:"BTC-USDT-SWAP",settleCcy:"USDT",ctType:"linear",state:"live",
    baseCcy:"BTC",ctVal:"0.01",ctValCcy:"BTC",lotSz:"1",minSz:"1",tickSz:"0.1"}];
  }else if(parsed.pathname==="/api/v5/public/funding-rate-history"){
   data=[56,48,40,32,24,16,8].map(hours=>({instId:"BTC-USDT-SWAP",
    fundingTime:String(now-hours*3600000),realizedRate:"0.0001"}));
  }else if(parsed.pathname==="/api/v5/market/history-mark-price-candles"){
   assert.equal(parsed.searchParams.get("bar"),"1H");
   assert.equal(parsed.searchParams.get("limit"),"100");
   data=Array.from({length:100},(_,i)=>[String(now-i*3600000),"60000","61000","59000","60000","1"]);
  }else throw new Error("UNEXPECTED_PUBLIC_ENDPOINT");
  return new Response(JSON.stringify({code:"0",msg:"",data}),{
   status:200,headers:{"content-type":"application/json"}
  });
 };
 const handle=await createOkxDemoExecutionRuntime({
  env,fetchImpl,cryptoProvider:webcrypto,clock:()=>now
 });
 const response=await handle(new Request(
  "https://preview.invalid/api/demo/strategy/backtest?instId=BTC-USDT-SWAP",
  {headers:{cookie:"__Host-okx_reviewer_session="+sessionSecret}}
 ));
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.mode,"demo");
 assert.equal(body.readOnly,true);
 assert.equal(body.ordersSubmitted,false);
 assert.equal(body.proposalCreated,false);
 assert.equal(body.instrumentId,"BTC-USDT-SWAP");
 assert.equal(body.candleCount,600);
 assert.equal(body.historyPages,6);
 assert.equal(typeof body.researchGate.passed,"boolean");
 assert.equal(calls.length,9);
 assert.ok(calls.every(call=>call.path.includes("BTC-USDT-SWAP")));
});
