import test from "node:test";
import assert from "node:assert/strict";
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
