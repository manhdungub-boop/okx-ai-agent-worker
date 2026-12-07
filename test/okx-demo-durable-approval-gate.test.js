import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoDurableApprovalGate } from "../src/okx-demo-durable-approval-gate.js";

const idToken="test-google-id-token";
const request=()=>new Request("https://preview.example.test/api/approve",{headers:{Authorization:"Bearer "+idToken}});
const intentId="intent-1",fingerprint="a".repeat(64);
function fixture({principal={subject:"google-sub",roles:["reviewer"]},authenticateRequest}={}){
 const calls=[];
 const ledger={
  async approveIntent(input){calls.push(["approve",input]);return {approved:true,reviewer:input.reviewer};},
  async rejectIntent(input){calls.push(["reject",input]);return {rejected:true,reviewer:input.reviewer};}
 };
 const gate=createOkxDemoDurableApprovalGate({ledger,authenticateRequest:authenticateRequest || (async()=>principal)});
 return {gate,calls};
}

test("forwards a verified Google ID token and ignores caller-supplied reviewer identity",async()=>{
 const {gate,calls}=fixture();
 const result=await gate.approve({request:request(),intentId,fingerprint,
  confirmationPhrase:"APPROVE intent-1",reviewer:"attacker@example.test"});
 assert.deepEqual(result,{approved:true,reviewer:undefined});
 assert.deepEqual(calls,[["approve",{intentId,fingerprint,confirmationPhrase:"APPROVE intent-1",idToken}]]);
});

test("requires a verified principal for both approval and rejection",async()=>{
 const {gate,calls}=fixture({principal:null});
 assert.deepEqual(await gate.approve({request:request(),intentId,fingerprint,confirmationPhrase:"APPROVE intent-1"}),
  {approved:false,reason:"AUTHENTICATION_REQUIRED"});
 assert.deepEqual(await gate.reject({request:request(),intentId,fingerprint,confirmationPhrase:"REJECT intent-1"}),
  {rejected:false,reason:"AUTHENTICATION_REQUIRED"});
 assert.equal(calls.length,0);
});

test("authentication exceptions and missing request fail closed",async()=>{
 const {gate,calls}=fixture({authenticateRequest:async()=>{throw new Error("JWKS unavailable");}});
 assert.deepEqual(await gate.approve({request:request(),intentId,fingerprint,confirmationPhrase:"APPROVE intent-1"}),
  {approved:false,reason:"AUTHENTICATION_REQUIRED"});
 assert.deepEqual(await gate.reject({intentId,fingerprint,confirmationPhrase:"REJECT intent-1"}),
  {rejected:false,reason:"AUTHENTICATION_REQUIRED"});
 assert.equal(calls.length,0);
});

test("durable ledger failures do not report successful approval or rejection",async()=>{
 const gate=createOkxDemoDurableApprovalGate({
  ledger:{async approveIntent(){throw new Error("db");},async rejectIntent(){throw new Error("db");}},
  authenticateRequest:async()=>({subject:"sub",roles:["reviewer"]})
 });
 assert.deepEqual(await gate.approve({request:request(),intentId,fingerprint,confirmationPhrase:"APPROVE intent-1"}),
  {approved:false,reason:"DURABLE_APPROVAL_FAILED"});
 assert.deepEqual(await gate.reject({request:request(),intentId,fingerprint,confirmationPhrase:"REJECT intent-1"}),
  {rejected:false,reason:"DURABLE_REJECTION_FAILED"});
});

test("rejects invalid gate configuration",()=>{
 assert.throws(()=>createOkxDemoDurableApprovalGate({}),/INVALID_DURABLE_APPROVAL_GATE/);
});


test("forwards an authenticated OAuth reviewer session secret to the Durable Object",async()=>{
 const sessionSecret="s".repeat(43);
 const {gate,calls}=fixture({principal:{subject:"google-sub",roles:["reviewer"],sessionSecret}});
 const noBearer=new Request("https://preview.example.test/api/approve",{method:"POST"});
 const result=await gate.approve({request:noBearer,intentId,fingerprint,confirmationPhrase:"APPROVE intent-1"});
 assert.deepEqual(result,{approved:true,reviewer:undefined});
 assert.deepEqual(calls,[[ "approve",{intentId,fingerprint,confirmationPhrase:"APPROVE intent-1",sessionSecret} ]]);
});
