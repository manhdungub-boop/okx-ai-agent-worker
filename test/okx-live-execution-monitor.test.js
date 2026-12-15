import test from "node:test";
import assert from "node:assert/strict";
import {runOkxLiveExecutionMonitor} from "../src/okx-live-execution-monitor.js";
const now=1800000000000;
function runtime({candidates=[],reconcile=async intentId=>({status:"RECONCILED",intentId})}={}){
 const calls=[];
 return {
  calls,
  value:{
   mode:"live",writeEnabled:false,
   ledger:{async listReconciliationCandidates(input){calls.push(["list",input]);return candidates;}},
   reconciler:{mode:"live",readOnly:true,async reconcileIntent(intentId){calls.push(["reconcile",intentId]);return reconcile(intentId);}}
  }
 };
}
test("runs due Live reconciliations sequentially in a bounded read-only batch",async()=>{
 const f=runtime({candidates:[{intentId:"a",state:"UNKNOWN"},{intentId:"b",state:"ACKNOWLEDGED"}]});
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now,batchSize:2});
 assert.equal(result.status,"RECONCILED");
 assert.equal(result.mode,"live");
 assert.equal(result.readOnly,true);
 assert.equal(result.exchangeOrderWrites,false);
 assert.equal(result.checked,2);
 assert.deepEqual(f.calls,[
  ["list",{now,limit:2,submissionTimeoutMs:15000}],
  ["reconcile","a"],["reconcile","b"]
 ]);
});
test("does not call the reconciler when no Live candidates are due",async()=>{
 const f=runtime();
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now});
 assert.equal(result.status,"NOT_DUE");
 assert.equal(result.checked,0);
 assert.deepEqual(f.calls,[["list",{now,limit:5,submissionTimeoutMs:15000}]]);
});
test("continues later candidates after a reconciler exception and rethrows the first failure",async()=>{
 const failure=new Error("read transport failed");
 const f=runtime({
  candidates:[{intentId:"a"},{intentId:"b"}],
  reconcile:async id=>{if(id==="a")throw failure;return {status:"RECONCILED",intentId:id};}
 });
 await assert.rejects(()=>runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now}),e=>e===failure);
 assert.deepEqual(f.calls,[["list",{now,limit:5,submissionTimeoutMs:15000}],["reconcile","a"],["reconcile","b"]]);
});
test("reports attention returned by the read-only reconciler",async()=>{
 const f=runtime({candidates:[{intentId:"a"}],reconcile:async intentId=>({status:"ATTENTION_REQUIRED",intentId})});
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now});
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.results[0].status,"ATTENTION_REQUIRED");
});
test("fails closed for write-enabled runtimes, Demo mode, invalid limits, and invalid candidates",async()=>{
 const f=runtime();
 await assert.rejects(()=>runOkxLiveExecutionMonitor({mode:"demo",runtime:f.value}),/LIVE_MODE_REQUIRED/);
 await assert.rejects(()=>runOkxLiveExecutionMonitor({mode:"live",runtime:{...f.value,writeEnabled:true}}),/INVALID_LIVE_EXECUTION_MONITOR/);
 await assert.rejects(()=>runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,batchSize:99}),/INVALID_LIVE_EXECUTION_MONITOR/);
 const invalid=runtime({candidates:[{state:"UNKNOWN"}]});
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:invalid.value,clock:()=>now});
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.results[0].reason,"INVALID_RECONCILIATION_CANDIDATE");
});
