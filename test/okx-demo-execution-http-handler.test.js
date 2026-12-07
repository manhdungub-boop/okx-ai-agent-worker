import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoExecutionHttpHandler } from "../src/okx-demo-execution-http-handler.js";

const fingerprint="a".repeat(64);
const proposal={instrumentId:"BTC-USDT-SWAP",direction:"long",contracts:"1",entryPrice:"50000",
 stopLossPrice:"49000",takeProfitPrice:"52000",liquidationPrice:"45000",leverage:2,marginMode:"isolated",orderType:"limit"};
function fixture({enabled=true,principal={subject:"owner-subject"},authenticateRequest,submitResult={submitted:true,status:"ACKNOWLEDGED"},cancellationClient=false,cancellationResult={cancelled:true,status:"TERMINAL_STATE_VERIFIED"}}={}){
 const calls=[];
 const coordinator={
  async propose(input){calls.push(["propose",input]);return {created:true,status:"AWAITING_HUMAN_APPROVAL",fingerprint,orderBody:{instId:"BTC-USDT-SWAP"}};},
  async approve(input){calls.push(["approve",input]);return {approved:true};},
  async reject(input){calls.push(["reject",input]);return {rejected:true};},
  async submitApproved(input){calls.push(["submit",input]);return submitResult;},
  async reconcile(id){calls.push(["reconcile",id]);return {status:"RECONCILED"};}
 };
 const ledger={
  async getIntent(id){calls.push(["getIntent",id]);return {intent_id:id,state:"AWAITING_APPROVAL",
   fingerprint,proposal,created_at:1,expires_at:2,reviewer:null,approved_at:null,rejected_at:null,
   exchange_order_id:null,filled_size:"0",reserved_notional_usdt:5,protection_status:"UNVERIFIED",last_reconciled_at:null};},
  async getEvents(id){calls.push(["getEvents",id]);return [{event_type:"AWAITING_APPROVAL"}];}
 };
 const handler=createOkxDemoExecutionHttpHandler({
  enabled,coordinator,ledger,
  authenticateRequest:authenticateRequest|| (async()=>principal),
  cancellationClient:cancellationClient?{async cancelUnfilledIntent(input){calls.push(["cancel",input]);return cancellationResult;}}:undefined
 });
 return {handler,calls};
}
function req(path,{method="GET",body,origin="https://preview.example.test",headers={}}={}){
 const init={method,headers:{...headers}};
 if(method!=="GET"&&method!=="HEAD"){
  init.headers["content-type"]="application/json";
  init.headers.Origin=origin;
  init.body=body===undefined?"{}":JSON.stringify(body);
 }
 return new Request("https://preview.example.test"+path,init);
}
async function payload(response){return response.json();}

test("API is inert and returns 404 unless explicitly enabled",async()=>{
 const {handler,calls}=fixture({enabled:false});
 const response=await handler(req("/api/demo/execution/health"));
 assert.equal(response.status,404);
 assert.deepEqual(await payload(response),{error:"NOT_FOUND"});
 assert.equal(calls.length,0);
});

test("requires an authenticated Google reviewer on every route",async()=>{
 const {handler,calls}=fixture({principal:null});
 const response=await handler(req("/api/demo/execution/health"));
 assert.equal(response.status,401);
 assert.equal(calls.length,0);
});

test("proposes only allowlisted input fields and never accepts client market data or IDs",async()=>{
 const {handler,calls}=fixture();
 const response=await handler(req("/api/demo/execution/proposals",{method:"POST",body:{proposal}}));
 assert.equal(response.status,201);
 assert.equal((await payload(response)).fingerprint,fingerprint);
 assert.deepEqual(calls[0],["propose",{proposal}]);
 const bad=await handler(req("/api/demo/execution/proposals",{method:"POST",body:{proposal:{...proposal,markPrice:"1"}}}));
 assert.equal(bad.status,400);
 assert.equal(calls.length,1);
});

test("blocks cross-origin POSTs before invoking the coordinator",async()=>{
 const {handler,calls}=fixture();
 const response=await handler(req("/api/demo/execution/proposals",{method:"POST",body:{proposal},origin:"https://attacker.example"}));
 assert.equal(response.status,403);
 assert.equal(calls.length,0);
});

test("returns only the durable intent view and its append-only events",async()=>{
 const {handler,calls}=fixture();
 const response=await handler(req("/api/demo/execution/intents/intent-1"));
 assert.equal(response.status,200);
 const result=await payload(response);
 assert.equal(result.intent.intentId,"intent-1");
 assert.equal(result.intent.reservedNotionalUsdt,5);
 assert.equal(result.intent.risk_policy_json,undefined);
 assert.deepEqual(result.events,[{event_type:"AWAITING_APPROVAL"}]);
 assert.deepEqual(calls.slice(0,2),[["getIntent","intent-1"],["getEvents","intent-1"]]);
});

test("approval and rejection require exact human phrase and pass the original authenticated request",async()=>{
 const {handler,calls}=fixture();
 const bad=await handler(req("/api/demo/execution/intents/intent-1/approve",{method:"POST",
  body:{fingerprint,confirmationPhrase:"APPROVE"}}));
 assert.equal(bad.status,400);
 const approved=await handler(req("/api/demo/execution/intents/intent-1/approve",{method:"POST",
  body:{fingerprint,confirmationPhrase:"APPROVE intent-1"}}));
 assert.equal(approved.status,200);
 assert.equal(calls.find(x=>x[0]==="approve")[1].intentId,"intent-1");
 assert.equal(calls.find(x=>x[0]==="approve")[1].request.headers.get("Origin"),"https://preview.example.test");
 const rejected=await handler(req("/api/demo/execution/intents/intent-1/reject",{method:"POST",
  body:{fingerprint,confirmationPhrase:"REJECT intent-1"}}));
 assert.equal(rejected.status,200);
 assert.equal(calls.find(x=>x[0]==="reject")[1].confirmationPhrase,"REJECT intent-1");
});

test("submission requires the approved fingerprint and returns 202 only when the coordinator confirms submission",async()=>{
 const {handler,calls}=fixture();
 const bad=await handler(req("/api/demo/execution/intents/intent-1/submit",{method:"POST",body:{}}));
 assert.equal(bad.status,400);
 const good=await handler(req("/api/demo/execution/intents/intent-1/submit",{method:"POST",body:{fingerprint}}));
 assert.equal(good.status,202);
 assert.deepEqual(calls.find(x=>x[0]==="submit"),["submit",{intentId:"intent-1",fingerprint}]);
});

test("does not report HTTP 202 when the coordinator did not submit the order",async()=>{
 const {handler,calls}=fixture({submitResult:{submitted:false,status:"SUBMISSION_CLAIM_REJECTED"}});
 const response=await handler(req("/api/demo/execution/intents/intent-1/submit",{method:"POST",body:{fingerprint}}));
 assert.equal(response.status,409);
 assert.deepEqual(await payload(response),{submitted:false,status:"SUBMISSION_CLAIM_REJECTED"});
 assert.equal(calls.filter(x=>x[0]==="submit").length,1);
});

test("cancel route requires the approved fingerprint and calls only the Demo cancellation client",async()=>{
 const {handler,calls}=fixture({cancellationClient:true});
 const bad=await handler(req("/api/demo/execution/intents/intent-1/cancel",{method:"POST",body:{}}));
 assert.equal(bad.status,400);
 const good=await handler(req("/api/demo/execution/intents/intent-1/cancel",{method:"POST",body:{fingerprint}}));
 assert.equal(good.status,200);
 assert.deepEqual(calls.find(x=>x[0]==="cancel"),["cancel",{intentId:"intent-1",fingerprint}]);
 const pending=fixture({cancellationClient:true,cancellationResult:{cancelled:false,status:"CANCEL_ACKNOWLEDGED_AWAITING_TERMINAL_READ"}});
 const accepted=await pending.handler(req("/api/demo/execution/intents/intent-1/cancel",{method:"POST",body:{fingerprint}}));
 assert.equal(accepted.status,202);
});

test("manual reconciliation is read-only and no cancel or amend routes exist",async()=>{
 const {handler,calls}=fixture();
 const response=await handler(req("/api/demo/execution/intents/intent-1/reconcile",{method:"POST",body:{}}));
 assert.equal(response.status,200);
 assert.deepEqual(calls.find(x=>x[0]==="reconcile"),["reconcile","intent-1"]);
 assert.equal((await handler(req("/api/demo/execution/intents/intent-1/cancel",{method:"POST",body:{}}))).status,404);
 assert.equal((await handler(req("/api/demo/execution/intents/intent-1/amend",{method:"POST",body:{}}))).status,404);
});

test("rejects oversized JSON and non-JSON content types",async()=>{
 const {handler}=fixture();
 const oversized=new Request("https://preview.example.test/api/demo/execution/proposals",{
  method:"POST",headers:{Origin:"https://preview.example.test","content-type":"application/json"},
  body:JSON.stringify({proposal,extra:"x".repeat(9000)})
 });
 assert.equal((await handler(oversized)).status,400);
 const wrongType=new Request("https://preview.example.test/api/demo/execution/proposals",{
  method:"POST",headers:{Origin:"https://preview.example.test","content-type":"text/plain"},body:"{}"
 });
 assert.equal((await handler(wrongType)).status,400);
});
