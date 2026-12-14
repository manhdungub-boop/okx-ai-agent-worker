import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionPreviewStatusHandler } from "../src/okx-live-execution-preview-handler.js";

const INTERNAL_RPC_CAPABILITY = "INTERNAL_RPC_CAPABILITY_FOR_TESTS_0123456789ABCDEF";

function fixture({ reviewer={subject:"reviewer-1",roles:["reviewer"]}, ledger={}, internalRpcCapability=INTERNAL_RPC_CAPABILITY }={}) {
  const calls=[];
  const stub={
    async getExecutionFreeze(capability){if(capability!==internalRpcCapability || typeof capability!=="string" || capability.length<40)throw new Error("LIVE_INTERNAL_RPC_UNAUTHORIZED");calls.push("freeze");return {frozen:false,reason:"unsafe secret content"};},
    async getExecutionInitialEquityBaseline(capability){if(capability!==INTERNAL_RPC_CAPABILITY)throw new Error("LIVE_INTERNAL_RPC_UNAUTHORIZED");calls.push("baseline");return {equityUsdt:100,occurredAt:1};},
    async getExecutionStrategyImportStreams(capability){if(capability!==INTERNAL_RPC_CAPABILITY)throw new Error("LIVE_INTERNAL_RPC_UNAUTHORIZED");calls.push("streams");return [
      {streamKey:"okx_live_fills:BTC-USDT-SWAP",complete:true,pagesCommitted:2,rowsCommitted:10},
      {streamKey:"okx_live_fills:ETH-USDT-SWAP",complete:false,pagesCommitted:1,rowsCommitted:4},
      {streamKey:"sensitive/invalid",complete:true,pagesCommitted:999,rowsCommitted:999}
    ];}
  };
  Object.assign(stub,ledger);
  const handler=createOkxLiveExecutionPreviewStatusHandler({
    authenticateRequest:async()=>reviewer,
    ledgerStubFactory:()=>stub,
    internalRpcCapability
  });
  return {handler,calls};
}

test("requires a reviewer session before reading the Live Preview ledger",async()=>{
 const {handler,calls}=fixture({reviewer:null});
 const response=await handler(new Request("https://preview.example/api/live/execution/preview/status"));
 assert.equal(response.status,401);
 assert.equal((await response.json()).error,"REVIEWER_AUTHENTICATION_REQUIRED");
 assert.deepEqual(calls,[]);
});

test("rejects sessions without reviewer role or subject",async()=>{
 for(const reviewer of [
  {subject:"reviewer-1",roles:["viewer"]},
  {subject:"",roles:["reviewer"]},
  {roles:["reviewer"]}
 ]){
  const {handler,calls}=fixture({reviewer});
  const response=await handler(new Request("https://preview.example/api/live/execution/preview/status"));
  assert.equal(response.status,401);
  assert.deepEqual(calls,[]);
 }
});

test("accepts GET only and never exposes an order execution capability",async()=>{
 const {handler,calls}=fixture();
 const response=await handler(new Request("https://preview.example/api/live/execution/preview/status",{method:"POST"}));
 assert.equal(response.status,405);
 assert.deepEqual(calls,[]);
});

test("returns only sanitized, authenticated read-only execution ledger status",async()=>{
 const {handler,calls}=fixture();
 const response=await handler(new Request("https://preview.example/api/live/execution/preview/status"));
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.status,"OK");
 assert.equal(body.mode,"live");
 assert.equal(body.readOnly,true);
 assert.equal(body.writeEnabled,false);
 assert.equal(body.exchangeOrderWrites,false);
 assert.equal(body.orderExecution,false);
 assert.equal(body.orderRoutesEnabled,false);
 assert.equal(body.frozen,false);
 assert.equal(body.freezeReason,null);
 assert.equal(body.equityBaselinePresent,true);
 assert.deepEqual(body.pnlImportStreams,[
  {streamKey:"okx_live_fills:BTC-USDT-SWAP",complete:true,pagesCommitted:2,rowsCommitted:10},
  {streamKey:"okx_live_fills:ETH-USDT-SWAP",complete:false,pagesCommitted:1,rowsCommitted:4},
  {streamKey:null,complete:true,pagesCommitted:999,rowsCommitted:999}
 ]);
 assert.deepEqual(calls.sort(),["baseline","freeze","streams"]);
});

test("fails closed when the reviewer ledger is unavailable",async()=>{
 const {handler}=fixture({ledger:{
  async getExecutionFreeze(){throw new Error("secret internal detail");}
 }});
 const response=await handler(new Request("https://preview.example/api/live/execution/preview/status"));
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"LIVE_PREVIEW_STATUS_UNAVAILABLE"});
});


test("fails closed without the Worker internal RPC capability before reading the Live ledger",async()=>{
 for(const internalRpcCapability of [undefined,"", "wrong-internal-capability"]){
  const {handler,calls}=fixture({internalRpcCapability});
  const response=await handler(new Request("https://preview.example/api/live/execution/preview/status"));
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:"LIVE_PREVIEW_STATUS_UNAVAILABLE"});
  assert.deepEqual(calls,[]);
 }
});
