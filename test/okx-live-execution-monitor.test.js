import test from "node:test";
import assert from "node:assert/strict";
import {runOkxLiveExecutionMonitor} from "../src/okx-live-execution-monitor.js";
const now=1800000000000;
function runtime({candidates=[],reconcile=async intentId=>({status:"RECONCILED",intentId}),freeze=async()=>({frozen:true})}={}){
 const calls=[];
 return {
  calls,
  value:{
   mode:"live",writeEnabled:false,
   ledger:{
    async listReconciliationCandidates(input){calls.push(["list",input]);return candidates;},
    async recordReconciliation(input){calls.push(["record",input]);return reconcile(input.intentId);},
    async freezeScope(input){calls.push(["freeze",input]);return freeze(input);}
   }
  }
 };
}
test("runs due Live reconciliations sequentially in a bounded read-only batch",async()=>{
 const f=runtime({candidates:[{intentId:"a",state:"UNKNOWN"},{intentId:"b",state:"ACKNOWLEDGED"}]});
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now,batchSize:2,beforeReconciliation:async()=>true});
 assert.equal(result.status,"RECONCILED");
 assert.equal(result.mode,"live");
 assert.equal(result.readOnly,true);
 assert.equal(result.exchangeOrderWrites,false);
 assert.equal(result.checked,2);
 assert.deepEqual(f.calls,[
  ["list",{now,limit:2,submissionTimeoutMs:15000}],
  ["record",{intentId:"a"}],["record",{intentId:"b"}]
 ]);
});
test("does not call the DO ledger RPC when no Live candidates are due",async()=>{
 const f=runtime();
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now});
 assert.equal(result.status,"NOT_DUE");
 assert.equal(result.checked,0);
 assert.deepEqual(f.calls,[["list",{now,limit:5,submissionTimeoutMs:15000}]]);
});
test("continues later candidates after a DO reconciliation exception and rethrows the first failure",async()=>{
 const failure=new Error("read transport failed");
 const f=runtime({
  candidates:[{intentId:"a"},{intentId:"b"}],
  reconcile:async id=>{if(id==="a")throw failure;return {status:"RECONCILED",intentId:id};}
 });
 await assert.rejects(()=>runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now,beforeReconciliation:async()=>true}),e=>e===failure);
 assert.deepEqual(f.calls,[["list",{now,limit:5,submissionTimeoutMs:15000}],["record",{intentId:"a"}],["freeze",{intentId:"a",reason:"RECONCILIATION_FAILED"}],["record",{intentId:"b"}]]);
});
test("reports attention returned by the trusted DO verifier",async()=>{
 const f=runtime({candidates:[{intentId:"a"}],reconcile:async intentId=>({status:"ATTENTION_REQUIRED",intentId})});
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now,beforeReconciliation:async()=>true});
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.results[0].status,"ATTENTION_REQUIRED");
});
test("surfaces deferred fill-history reconciliation as attention, not a healthy batch",async()=>{
 const f=runtime({candidates:[{intentId:"a"}],reconcile:async intentId=>({
  status:"FILL_HISTORY_PENDING",intentId,reason:"ORDER_FILL_HISTORY_REFRESHED"
 })});
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now,beforeReconciliation:async()=>true});
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.results[0].status,"FILL_HISTORY_PENDING");
 assert.equal(result.results[0].reason,"ORDER_FILL_HISTORY_REFRESHED");
 assert.equal(f.calls.filter(call=>call[0]==="freeze").length,0);
});

test("surfaces unresolved order lookup as attention, not a healthy batch",async()=>{
 const f=runtime({candidates:[{intentId:"a"}],reconcile:async intentId=>({
  status:"ORDER_NOT_FOUND_UNRESOLVED",intentId
 })});
 const result=await runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now,beforeReconciliation:async()=>true});
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.results[0].status,"ORDER_NOT_FOUND_UNRESOLVED");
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

test("fails closed with a distinct error when the execution scope cannot be latched",async()=>{
 const f=runtime({
  candidates:[{intentId:"a"}],
  reconcile:async()=>{throw new Error("reconciliation transport failure");},
  freeze:async()=>{throw new Error("freeze transport failure");}
 });
 await assert.rejects(
  ()=>runOkxLiveExecutionMonitor({mode:"live",runtime:f.value,clock:()=>now,beforeReconciliation:async()=>true}),
  /LIVE_EXECUTION_SCOPE_FREEZE_FAILED/
 );
 assert.deepEqual(f.calls,[
  ["list",{now,limit:5,submissionTimeoutMs:15000}],
  ["record",{intentId:"a"}],
  ["freeze",{intentId:"a",reason:"RECONCILIATION_FAILED"}]
 ]);
});
