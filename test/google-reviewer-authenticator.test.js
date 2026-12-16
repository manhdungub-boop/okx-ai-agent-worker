import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createGoogleReviewerAuthenticator,
  GOOGLE_OIDC_ISSUER,
  GOOGLE_OIDC_JWKS_URI
} from "../src/google-reviewer-authenticator.js";
import { createOkxDemoHumanApprovalGate } from "../src/okx-demo-human-approval-gate.js";

const now=1800000000000;
const clientId="okx-preview-client-id.apps.googleusercontent.com";
const cryptoProvider=webcrypto;
const b64url=bytes=>{
 const data=typeof bytes==="string"?new TextEncoder().encode(bytes):bytes;
 let binary="";
 for(const byte of data) binary+=String.fromCharCode(byte);
 return btoa(binary).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
};
async function keys(){
 const pair=await cryptoProvider.subtle.generateKey({
  name:"RSASSA-PKCS1-v1_5",modulusLength:2048,
  publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"
 },true,["sign","verify"]);
 const jwk=await cryptoProvider.subtle.exportKey("jwk",pair.publicKey);
 Object.assign(jwk,{kid:"google-preview-key",use:"sig",alg:"RS256",key_ops:["verify"]});
 return {pair,jwk};
}
async function token(pair,claims={},header={}){
 const h=b64url(JSON.stringify({alg:"RS256",kid:"google-preview-key",typ:"JWT",...header}));
 const p=b64url(JSON.stringify({
  iss:GOOGLE_OIDC_ISSUER,aud:clientId,sub:"google-reviewer-subject",
  iat:Math.floor(now/1000)-1,exp:Math.floor(now/1000)+300,
  roles:["attacker"],...claims
 }));
 const input=h+"."+p;
 const signature=await cryptoProvider.subtle.sign("RSASSA-PKCS1-v1_5",pair.privateKey,new TextEncoder().encode(input));
 return input+"."+b64url(new Uint8Array(signature));
}
function response(jwks,status=200){
 return new Response(JSON.stringify(jwks),{status,headers:{"content-type":"application/json"}});
}
function request(jwt){
 return new Request("https://preview.example.test/api/demo/execution/approve",{
  method:"POST",headers:{Authorization:"Bearer "+jwt,Origin:"https://preview.example.test"}
 });
}
async function fixture(){
 const {pair,jwk}=await keys();
 const calls=[];
 const auth=createGoogleReviewerAuthenticator({
  clientId,allowedSubjects:["google-reviewer-subject"],
  fetchImpl:async(url,options)=>{
   calls.push({url,options});
   return response({keys:[jwk]});
  },
  cryptoProvider,clock:()=>now
 });
 return {pair,jwk,auth,calls};
}

test("requires explicit Google OAuth audience and a valid subject allowlist",()=>{
 assert.throws(()=>createGoogleReviewerAuthenticator({clientId,allowedSubjects:[]}),/GOOGLE_REVIEWER_CONFIGURATION_INVALID/);
 assert.throws(()=>createGoogleReviewerAuthenticator({clientId:" ",allowedSubjects:["sub"]}),/GOOGLE_REVIEWER_CONFIGURATION_INVALID/);
 assert.throws(()=>createGoogleReviewerAuthenticator({clientId,allowedSubjects:["sub","sub"]}),/GOOGLE_REVIEWER_CONFIGURATION_INVALID/);
 assert.throws(()=>createGoogleReviewerAuthenticator({clientId,allowedSubjects:["bad subject"]}),/GOOGLE_REVIEWER_CONFIGURATION_INVALID/);
});

test("verifies a Google OIDC token and derives reviewer role from server-side sub allowlist",async()=>{
 const {pair,auth,calls}=await fixture();
 const jwt=await token(pair);
 const principal=await auth(request(jwt));
 assert.deepEqual(principal,{subject:"google-reviewer-subject",roles:["reviewer"]});
 assert.deepEqual(await auth(request(jwt)),principal);
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,GOOGLE_OIDC_JWKS_URI);
 assert.equal(calls[0].options.method,"GET");
 assert.equal(calls[0].options.redirect,"manual");
});

test("binds OAuth ID token nonce and diagnostic identity to the expected transaction",async()=>{
 const {pair,auth}=await fixture();
 const jwt=await token(pair,{nonce:"expected-nonce-value"});
 assert.deepEqual(await auth(request(jwt),{expectedNonce:"expected-nonce-value"}),
  {subject:"google-reviewer-subject",roles:["reviewer"]});
 assert.equal(await auth(request(jwt),{expectedNonce:"different-nonce-value"}),null);
 assert.equal(await auth(request(jwt),{expectedNonce:"bad"}),null);
});
test("rejects unlisted subjects even when the token claims reviewer role",async()=>{
 const {pair,auth}=await fixture();
 assert.equal(await auth(request(await token(pair,{sub:"attacker-subject",roles:["reviewer"]}))),null);
});

test("rejects wrong issuer, audience, expired and future-issued Google tokens",async()=>{
 const {pair,auth}=await fixture();
 assert.equal(await auth(request(await token(pair,{iss:"https://attacker.example"}))),null);
 assert.equal(await auth(request(await token(pair,{aud:"another-client"}))),null);
 assert.equal(await auth(request(await token(pair,{exp:Math.floor(now/1000)-100}))),null);
 assert.equal(await auth(request(await token(pair,{iat:Math.floor(now/1000)+300}))),null);
});

test("validates authorized party when Google audience is an array",async()=>{
 const {pair,auth}=await fixture();
 assert.equal(await auth(request(await token(pair,{aud:[clientId,"another-client"]}))),null);
 const accepted=await auth(request(await token(pair,{aud:[clientId,"another-client"],azp:clientId})));
 assert.deepEqual(accepted,{subject:"google-reviewer-subject",roles:["reviewer"]});
 assert.equal(await auth(request(await token(pair,{azp:"attacker-client"}))),null);
});

test("rejects altered signatures, token-selected JWKS URLs, and unsupported algorithms",async()=>{
 const {pair,auth}=await fixture();
 const jwt=await token(pair);
 const parts=jwt.split(".");
 assert.equal(await auth(request(parts[0]+"."+parts[1]+"."+b64url("bad-signature"))),null);
 assert.equal(await auth(request(await token(pair,{}, {jku:"https://attacker.example/jwks"}))),null);
 assert.equal(await auth(request(await token(pair,{}, {alg:"none"}))),null);
});

test("rejects private RSA material in the pinned Google JWKS",async()=>{
 const {pair,jwk}=await keys();
 const auth=createGoogleReviewerAuthenticator({
  clientId,allowedSubjects:["google-reviewer-subject"],
  fetchImpl:async()=>response({keys:[{...jwk,d:"private-key-material"}]}),
  cryptoProvider,clock:()=>now
 });
 assert.equal(await auth(request(await token(pair))),null);
});

test("fails closed when Google's pinned JWKS endpoint is unavailable or malformed",async()=>{
 const {pair}=await fixture();
 const jwt=await token(pair);
 const unavailable=createGoogleReviewerAuthenticator({
  clientId,allowedSubjects:["google-reviewer-subject"],
  fetchImpl:async()=>response({keys:[]},503),cryptoProvider,clock:()=>now
 });
 await assert.rejects(()=>unavailable(request(jwt)),/GOOGLE_JWKS_UNAVAILABLE/);
 const malformed=createGoogleReviewerAuthenticator({
  clientId,allowedSubjects:["google-reviewer-subject"],
  fetchImpl:async()=>new Response("not-json",{status:200,headers:{"content-type":"text/plain"}}),
  cryptoProvider,clock:()=>now
 });
 await assert.rejects(()=>malformed(request(jwt)),/GOOGLE_JWKS_CONTENT_TYPE_INVALID/);
});

test("verified Google subject passes human approval gate and forwards ID token for durable re-verification",async()=>{
 const {pair,auth}=await fixture();
 const calls=[];
 const gate=createOkxDemoHumanApprovalGate({
  authenticateRequest:auth,
  ledger:{
   approveIntent(input){calls.push(input);return {approved:true};},
   rejectIntent(){return {rejected:true};}
  },
  clock:()=>now
 });
 const jwt=await token(pair);
 const result=await gate.approve({
  request:request(jwt),intentId:"intent-google-review",
  fingerprint:"a".repeat(64),confirmationPhrase:"APPROVE intent-google-review"
 });
 assert.equal(result.approved,true);
 assert.equal(calls.length,1);
 assert.equal(calls[0].reviewer,"google-reviewer-subject");
 assert.equal(calls[0].idToken,jwt);
});

test("refreshes each previously unseen Google key id while rate-limiting repeats",async()=>{
  const previous=await keys();
  const rotated=await keys();
  rotated.jwk.kid="google-preview-rotated-key";
  let currentJwks={keys:[previous.jwk]};
  const calls=[];
  const auth=createGoogleReviewerAuthenticator({
   clientId,allowedSubjects:["google-reviewer-subject"],
   fetchImpl:async(url,options)=>{calls.push({url,options});return response(currentJwks);},
   cryptoProvider,clock:()=>now
  });
  assert.deepEqual(await auth(request(await token(previous.pair))),{
   subject:"google-reviewer-subject",roles:["reviewer"]
  });
  currentJwks={keys:[rotated.jwk]};
  assert.deepEqual(await auth(request(await token(rotated.pair,{}, {kid:rotated.jwk.kid}))),{
   subject:"google-reviewer-subject",roles:["reviewer"]
  });
  assert.equal(calls.length,2);
  const unknown=await keys();
  unknown.jwk.kid="google-preview-unknown-key";
  const unknownToken=await token(unknown.pair,{}, {kid:unknown.jwk.kid});
  assert.equal(await auth(request(unknownToken)),null);
  assert.equal(calls.length,3);
  assert.equal(await auth(request(unknownToken)),null);
  assert.equal(calls.length,3);
  const anotherUnknown=await keys();
  anotherUnknown.jwk.kid="google-preview-another-unknown-key";
  assert.equal(await auth(request(await token(anotherUnknown.pair,{}, {kid:anotherUnknown.jwk.kid}))),null);
  assert.equal(calls.length,4);
});

test("retries a rotated Google key after the same kid cooldown when publication races the first refresh",async()=>{
  const previous=await keys();
  const rotated=await keys();
  rotated.jwk.kid="google-preview-raced-rotation";
  let fetchCount=0;
  let currentTime=now;
  const auth=createGoogleReviewerAuthenticator({
   clientId,allowedSubjects:["google-reviewer-subject"],
   fetchImpl:async()=>{
    fetchCount++;
    return response({keys:fetchCount<=2?[previous.jwk]:[rotated.jwk]});
   },
   cryptoProvider,clock:()=>currentTime
  });
  const rotatedToken=await token(rotated.pair,{}, {kid:rotated.jwk.kid});
  assert.equal(await auth(request(rotatedToken)),null);
  assert.equal(fetchCount,2);
  assert.equal(await auth(request(rotatedToken)),null);
  assert.equal(fetchCount,2);
  currentTime+=30001;
  assert.deepEqual(await auth(request(rotatedToken)),{
   subject:"google-reviewer-subject",roles:["reviewer"]
  });
  assert.equal(fetchCount,3);
});
