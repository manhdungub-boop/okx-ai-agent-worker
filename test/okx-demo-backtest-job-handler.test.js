import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoBacktestJobHandler } from "../src/okx-demo-backtest-job-handler.js";

const now=1800000000000,jobId="00000000-0000-4000-8000-000000000001";
const reviewer={subject:"reviewer",roles:["reviewer"]};
function fixture({enabled=true,reviewerValue=reviewer}={}){
 const calls=[];
 const stub={
  async startJob(input){assert.equal(input.ownerSubject,"01".repeat(32));calls.push(["start",input]);return {jobId:input.jobId,status:"QUEUED",instrumentId:input.instrumentId};},
  async getJob(input){assert.equal(input.ownerSubject,"01".repeat(32));calls.push(["get",input]);return {jobId:input.jobId,status:"RUNNING",pagesFetched:2};},
  async cancelJob(input){assert.equal(input.ownerSubject,"01".repeat(32));calls.push(["cancel",input]);return {jobId:input.jobId,status:"CANCELLED"};}
 };
 const binding={idFromName(name){assert.equal(name,"okx-demo-backtest-jobs-v1");return "job-object";},
  get(id){assert.equal(id,"job-object");return stub;}};
 const handler=createOkxDemoBacktestJobHandler({authenticateRequest:async()=>reviewerValue,
  ledgerBinding:binding,cryptoProvider:{randomUUID:()=>jobId,subtle:{async digest(){return new Uint8Array(32).fill(1).buffer;}}},clock:()=>now,enabled});
 return {handler,calls};
}
const post=(url,body,headers={})=>new Request(url,{method:"POST",headers:{
 "content-type":"application/json",origin:"https://preview.invalid",...headers
 },body:JSON.stringify(body)});
test("starts a reviewer-authenticated same-origin read-only backtest job",async()=>{
 const {handler,calls}=fixture();
 const response=await handler(post("https://preview.invalid/api/demo/strategy/backtest/jobs",{instrumentId:"BTC-USDT-SWAP"}));
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.status,"ACCEPTED");
 assert.equal(body.mode,"demo");assert.equal(body.readOnly,true);assert.equal(body.ordersSubmitted,false);
 assert.equal(body.job.jobId,jobId);assert.equal(calls[0][0],"start");
 assert.equal(calls[0][1].now,now);
});

test("returns status and cancels only the requested job",async()=>{
 const {handler,calls}=fixture();
 const status=await handler(new Request("https://preview.invalid/api/demo/strategy/backtest/jobs/"+jobId));
 assert.equal(status.status,200);
 assert.equal((await status.json()).job.status,"RUNNING");
 const cancel=await handler(post("https://preview.invalid/api/demo/strategy/backtest/jobs/"+jobId+"/cancel",{}));
 assert.equal(cancel.status,200);
 assert.equal((await cancel.json()).job.status,"CANCELLED");
 assert.deepEqual(calls.map(x=>x[0]),["get","cancel"]);
});

test("rejects CSRF, unauthenticated reviewers and malformed start payloads",async()=>{
 const csrf=fixture();
 const badOrigin=await csrf.handler(new Request("https://preview.invalid/api/demo/strategy/backtest/jobs",{
  method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({instrumentId:"BTC-USDT-SWAP"})
 }));
 assert.equal(badOrigin.status,403);
 const unauth=fixture({reviewerValue:null});
 const denied=await unauth.handler(post("https://preview.invalid/api/demo/strategy/backtest/jobs",{instrumentId:"BTC-USDT-SWAP"}));
 assert.equal(denied.status,401);
 const invalid=fixture();
 const badBody=await invalid.handler(post("https://preview.invalid/api/demo/strategy/backtest/jobs",{instrumentId:"DOGE-USDT-SWAP",extra:true}));
 assert.equal(badBody.status,400);
 assert.equal(invalid.calls.length,0);
});

test("keeps job routes disabled unless explicitly enabled in Preview",async()=>{
 const {handler}=fixture({enabled:false});
 const response=await handler(post("https://preview.invalid/api/demo/strategy/backtest/jobs",{instrumentId:"BTC-USDT-SWAP"}));
 assert.equal(response.status,404);
});
