import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createGoogleReviewerSessionAuthenticator } from "../src/google-reviewer-session-authenticator.js";
import { createCloudflareAccessReviewerAuthenticator } from "../src/cloudflare-access-reviewer-authenticator.js";

const now=1800000000000;
const secret="s".repeat(43);
async function hash(value){
 const digest=await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
 return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
}

test("Google reviewer cookie resolves, touches and returns a CSRF-bound session",async()=>{
 const sessionHash=await hash("okx-google-reviewer-session:v1:"+secret),calls=[];
 const session={subject:"reviewer-subject",createdAt:now,absoluteExpiresAt:now+3600000,idleExpiresAt:now+1800000};
 const ledger={
  async resolveReviewerSession(input){calls.push(["resolve",input]);return session;},
  async touchReviewerSession(input){calls.push(["touch",input]);return session;}
 };
 const auth=createGoogleReviewerSessionAuthenticator({executionLedger:ledger,cryptoProvider:webcrypto,clock:()=>now});
 const request=new Request("https://preview.example.test/auth/session",{headers:{cookie:"__Host-okx_reviewer_session="+secret}});
 const principal=await auth(request);
 assert.equal(principal.subject,"reviewer-subject");
 assert.equal(principal.roles[0],"reviewer");
 assert.equal(principal.sessionSecret,secret);
 assert.equal(principal.csrfToken,await hash("okx-google-reviewer-csrf:v1:"+secret));
 assert.equal(calls[0][1].sessionHash,sessionHash);
 assert.equal(calls[1][0],"touch");
});

test("Google reviewer cookie rejects missing, duplicate and expired sessions",async()=>{
 const ledger={async resolveReviewerSession(){return null;},async touchReviewerSession(){throw new Error("not reached");}};
 const auth=createGoogleReviewerSessionAuthenticator({executionLedger:ledger,cryptoProvider:webcrypto,clock:()=>now});
 assert.equal(await auth(new Request("https://preview.example.test/auth/session")),null);
 assert.equal(await auth(new Request("https://preview.example.test/auth/session",{headers:{
  cookie:"__Host-okx_reviewer_session="+secret+"; __Host-okx_reviewer_session="+secret
 }})),null);
 assert.equal(await auth(new Request("https://preview.example.test/auth/session",{headers:{
  cookie:"__Host-okx_reviewer_session="+secret
 }})),null);
});

test("Cloudflare Access identity must match the pinned reviewer email before session creation",async()=>{
 const calls=[],assertion="a".repeat(96);
 const ledger={
  async resolveReviewerSession(){return null;},
  async touchReviewerSession(){return null;},
  async createReviewerSession(input){calls.push(input);return {created:true};}
 };
 const auth=createCloudflareAccessReviewerAuthenticator({
  executionLedger:ledger,identity:{email:"owner@example.com"},expectedEmail:"owner@example.com",
  cryptoProvider:webcrypto,clock:()=>now,subject:"cloudflare-access-owner"
 });
 const request=new Request("https://preview.example.test/auth/session",{headers:{"Cf-Access-Jwt-Assertion":assertion}});
 const principal=await auth(request);
 assert.equal(principal.subject,"cloudflare-access-owner");
 assert.equal(principal.authMethod,"cloudflare_access");
 assert.equal(calls.length,1);
 assert.equal(calls[0].subject,"cloudflare-access-owner");
 assert.equal(calls[0].createdAt,now);
});

test("Cloudflare Access reviewer rejects mismatched owner identity and missing assertion",()=>{
 const ledger={createReviewerSession(){},resolveReviewerSession(){},touchReviewerSession(){}};
 assert.throws(()=>createCloudflareAccessReviewerAuthenticator({
  executionLedger:ledger,identity:{email:"other@example.com"},expectedEmail:"owner@example.com",
  cryptoProvider:webcrypto,clock:()=>now
 }),/CLOUDFLARE_ACCESS_REVIEWER_CONFIGURATION_INVALID/);
 const auth=createCloudflareAccessReviewerAuthenticator({
  executionLedger:ledger,identity:{email:"owner@example.com"},expectedEmail:"owner@example.com",
  cryptoProvider:webcrypto,clock:()=>now
 });
 return auth(new Request("https://preview.example.test/auth/session")).then(value=>assert.equal(value,null));
});
