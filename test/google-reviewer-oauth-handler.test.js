import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createGoogleReviewerOAuthHandler } from "../src/google-reviewer-oauth-handler.js";

const now=1800000000000;
const env={
 OKX_DEMO_PREVIEW_ORIGIN:"https://preview.example.test",
 GOOGLE_OAUTH_CLIENT_ID:"okx-preview-client-id.apps.googleusercontent.com",
 GOOGLE_OAUTH_CLIENT_SECRET:"test-client-secret",
 GOOGLE_REVIEWER_SUBJECTS:"reviewer-subject"
};
function fixture({admission={allowed:true,retryAt:now+60000}}={}){
 const calls=[];
 const ledger={
  async admitOAuthStart(input){calls.push(["admit",input]);return admission;},
  async createOAuthTransaction(input){calls.push(["createTransaction",input]);return {created:true};},
  async consumeOAuthTransaction(input){calls.push(["consumeTransaction",input]);return null;},
  async createReviewerSession(input){calls.push(["createSession",input]);return {created:true};},
  async resolveReviewerSession(input){calls.push(["resolveSession",input]);return null;},
  async revokeReviewerSession(input){calls.push(["revokeSession",input]);return {revoked:true};}
 };
 const handler=createGoogleReviewerOAuthHandler({
  env,executionLedger:ledger,authenticateGoogle:async()=>null,
  fetchImpl:async()=>{throw new Error("unexpected network");},
  cryptoProvider:webcrypto,clock:()=>now
 });
 return {handler,calls};
}
function request(path,headers={}){
 return new Request("https://preview.example.test"+path,{method:"GET",headers:{
  "cf-connecting-ip":"203.0.113.10",...headers
 }});
}

test("starts Google OAuth with state, nonce, S256 PKCE and one-use durable transaction",async()=>{
 const {handler,calls}=fixture();
 const response=await handler(request("/auth/google/start"));
 assert.equal(response.status,302);
 const location=new URL(response.headers.get("location"));
 assert.equal(location.origin,"https://accounts.google.com");
 assert.equal(location.pathname,"/o/oauth2/v2/auth");
 assert.equal(location.searchParams.get("client_id"),env.GOOGLE_OAUTH_CLIENT_ID);
 assert.equal(location.searchParams.get("redirect_uri"),env.OKX_DEMO_PREVIEW_ORIGIN+"/auth/google/callback");
 assert.equal(location.searchParams.get("code_challenge_method"),"S256");
 assert.match(location.searchParams.get("state"),/^[A-Za-z0-9_-]{43}$/);
 assert.match(location.searchParams.get("nonce"),/^[A-Za-z0-9_-]{43}$/);
 assert.match(location.searchParams.get("code_challenge"),/^[A-Za-z0-9_-]{43}$/);
 const cookie=response.headers.get("set-cookie");
 assert.match(cookie,/__Host-okx_oauth_tx=/);
 const transaction=calls.find(x=>x[0]==="createTransaction")[1];
 assert.match(transaction.stateHash,/^[a-f0-9]{64}$/);
 assert.match(transaction.cookieHash,/^[a-f0-9]{64}$/);
 assert.equal(transaction.nonce,location.searchParams.get("nonce"));
 assert.ok(transaction.expiresAt-transaction.now<=300000);
});

test("enforces origin and durable admission rate limit before OAuth redirect",async()=>{
 const {handler:capped}=fixture({admission:{allowed:false,retryAt:now+120000}});
 const limited=await capped(request("/auth/google/start"));
 assert.equal(limited.status,429);
 assert.equal(limited.headers.get("retry-after"),"120");
 const {handler}=fixture();
 const invalid=await handler(new Request("https://attacker.example/auth/google/start",{
  headers:{"cf-connecting-ip":"203.0.113.10"}
 }));
 assert.equal(invalid.status,403);
});

test("unknown routes are not handled by the OAuth module",async()=>{
 const {handler}=fixture();
 assert.equal(await handler(request("/auth/unknown")),null);
});
