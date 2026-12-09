import test from "node:test";
import assert from "node:assert/strict";
import worker, { OkxDemoSnapshotLedger, runOkxDemoSnapshotCron, runOkxDemoScheduledTasks } from "../src/okx-demo-worker.js";

const now = 1_800_000_000_000;

function makeLedger({ latest, claimed = true } = {}) {
 const calls=[];
 return {
  calls,
  async getLatestSnapshotTimes(){calls.push("latest");return latest??{equitySnapshotAt:null,cashBalanceSnapshotAt:null};},
  async claimSnapshotRun(input){calls.push(["claim",input]);return {claimed,leaseUntil:input.now+input.leaseMs};},
  async releaseSnapshotRun(input){calls.push(["release",input]);return true;}
 };
}

function makeEnv(ledger,overrides={}) {
 return {
  OKX_DEMO_MODE:"demo",OKX_DEMO_API_KEY:"demo-key",OKX_DEMO_SECRET_KEY:"demo-secret",
  OKX_DEMO_PASSPHRASE:"demo-passphrase",
  OKX_DEMO_LEDGER:{
   idFromName(name){assert.equal(name,"okx-demo-preview-single-account");return "demo-object-id";},
   get(id){assert.equal(id,"demo-object-id");return ledger;}
  },
  ...overrides
 };
}

test("cron fails closed unless explicitly configured for Demo mode",async()=>{
 const ledger=makeLedger();
 await assert.rejects(()=>runOkxDemoSnapshotCron(makeEnv(ledger,{OKX_DEMO_MODE:"live"}),()=>now),/DEMO_MODE_REQUIRED/);
 assert.deepEqual(ledger.calls,[]);
});

test("cron fails closed when the dedicated ledger binding is absent",async()=>{
 await assert.rejects(()=>runOkxDemoSnapshotCron({OKX_DEMO_MODE:"demo"},()=>now),/DEMO_LEDGER_BINDING_REQUIRED/);
});

test("cron rejects invalid scheduler clocks before reading or claiming the ledger",async()=>{
 const ledger=makeLedger();
 await assert.rejects(()=>runOkxDemoSnapshotCron(makeEnv(ledger),()=>Number.NaN),/INVALID_SCHEDULER_CLOCK/);
 assert.deepEqual(ledger.calls,[]);
});

test("cron stops for future or malformed snapshot timestamps",async()=>{
 const ledger=makeLedger({latest:{equitySnapshotAt:now+1,cashBalanceSnapshotAt:now-10000}});
 const result=await runOkxDemoSnapshotCron(makeEnv(ledger),()=>now);
 assert.equal(result.status,"ATTENTION_REQUIRED");
 assert.equal(result.reason,"SNAPSHOT_CLOCK_SKEW");
 assert.equal(result.orderExecution,false);
 assert.deepEqual(ledger.calls,["latest"]);
});

test("cron skips a fresh pair of snapshots without claiming a lease",async()=>{
 const ledger=makeLedger({latest:{equitySnapshotAt:now-30000,cashBalanceSnapshotAt:now-20000}});
 const result=await runOkxDemoSnapshotCron(makeEnv(ledger),()=>now);
 assert.equal(result.status,"NOT_DUE");
 assert.equal(result.mode,"demo");
 assert.equal(result.readOnly,true);
 assert.equal(result.orderExecution,false);
 assert.deepEqual(ledger.calls,["latest"]);
});

test("cron skips duplicate invocations when another scheduler owns the lease",async()=>{
 const ledger=makeLedger({claimed:false});
 const result=await runOkxDemoSnapshotCron(makeEnv(ledger),()=>now);
 assert.equal(result.status,"SKIPPED_ALREADY_RUNNING");
 assert.equal(result.orderExecution,false);
 assert.equal(ledger.calls.length,2);
 assert.equal(ledger.calls[0],"latest");
 assert.equal(ledger.calls[1][0],"claim");
});

test("cron releases its lease when Demo credentials are missing",async()=>{
 const ledger=makeLedger();
 await assert.rejects(()=>runOkxDemoSnapshotCron(makeEnv(ledger,{OKX_DEMO_SECRET_KEY:""}),()=>now),/OKX_DEMO_CREDENTIALS_REQUIRED/);
 assert.equal(ledger.calls[0],"latest");
 assert.equal(ledger.calls[1][0],"claim");
 assert.equal(ledger.calls[2][0],"release");
 assert.equal(ledger.calls[2][1].token.length>0,true);
});

test("cron does not claim a lease when snapshot storage read fails",async()=>{
 const ledger=makeLedger();
 ledger.getLatestSnapshotTimes=async()=>{throw new Error("STORAGE_UNAVAILABLE");};
 await assert.rejects(()=>runOkxDemoSnapshotCron(makeEnv(ledger),()=>now),/STORAGE_UNAVAILABLE/);
 assert.deepEqual(ledger.calls,[]);
});

test("scheduled tasks never start execution reconciliation while either Preview execution flag is false",async()=>{
 const env=makeEnv(makeLedger(),{
  OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_ORDER_WRITES_ENABLED:"false"
 });
 let monitorCalls=0;
 const result=await runOkxDemoScheduledTasks(env,{
  snapshotCron:async()=>({status:"NOT_DUE",readOnly:true}),
  executionMonitorCron:async()=>{monitorCalls++;return {status:"RECONCILED"};}
 });
 assert.equal(result.executionMonitor.status,"DISABLED");
 assert.equal(result.executionMonitor.exchangeOrderWrites,false);
 assert.equal(monitorCalls,0);
});

test("scheduled tasks run the read-only execution monitor only when both Preview flags are true",async()=>{
 const env=makeEnv(makeLedger(),{
  OKX_DEMO_EXECUTION_ENABLED:"true",OKX_DEMO_ORDER_WRITES_ENABLED:"true"
 });
 let monitorCalls=0;
 const result=await runOkxDemoScheduledTasks(env,{
  snapshotCron:async()=>({status:"NOT_DUE",readOnly:true}),
  executionMonitorCron:async receivedEnv=>{
   monitorCalls++;
   assert.equal(receivedEnv,env);
   return {status:"NOT_DUE",mode:"demo",readOnly:true,exchangeOrderWrites:false};
  }
 });
 assert.equal(monitorCalls,1);
 assert.equal(result.executionMonitor.readOnly,true);
 assert.equal(result.executionMonitor.exchangeOrderWrites,false);
});

test("Worker landing page checks the Google session and reveals reviewer tools only after authentication",async()=>{
 const response=await worker.fetch(new Request("https://preview.invalid/"));
 assert.equal(response.status,200);
 assert.match(response.headers.get("content-type"),/text\/html/);
 const html=await response.text();
 assert.match(html,/OKX AI Agent - Preview/);
 assert.match(html,/fetch\("\/auth\/session"/);
 assert.match(html,/session\.authenticated === true/);
 assert.match(html,/Đã đăng nhập Google thành công/);
 assert.match(html,/api\/demo\/account\/health/);
 assert.match(html,/api\/demo\/strategy\/backtest/);
 assert.ok(html.includes("/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP"));
 assert.ok(html.includes("/api/demo/risk/diagnostics"));
 assert.match(response.headers.get("content-security-policy"),/script-src 'nonce-[a-f0-9]{32}'/);
 assert.match(response.headers.get("content-security-policy"),/connect-src 'self'/);
 assert.equal(response.headers.get("cache-control"),"no-store, max-age=0");
});

test("Worker keeps execution HTTP closed without the explicit Preview flag",async()=>{
 const response=await worker.fetch(new Request("https://preview.invalid/api/demo/execution/health"),{OKX_DEMO_EXECUTION_ENABLED:"false"});
 assert.equal(response.status,404);
 assert.equal(await response.text(),"Not Found");
});

test("Worker returns a generic unavailable response when explicitly enabled but not fully configured",async()=>{
 const response=await worker.fetch(new Request("https://preview.invalid/api/demo/execution/health"),{OKX_DEMO_EXECUTION_ENABLED:"true"});
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"DEMO_EXECUTION_UNAVAILABLE"});
});

test("Worker module exports the Durable Object class for its dedicated binding",()=>{
 assert.equal(typeof OkxDemoSnapshotLedger,"function");
});

test("scheduled handler registers a caught task and does not leak Cron errors",async()=>{
 let registered;
 const ctx={waitUntil(promise){registered=promise;}};
 const previousError=console.error,logs=[];
 console.error=(...args)=>logs.push(args);
 try{
  await worker.scheduled({}, {OKX_DEMO_MODE:"demo"}, ctx);
  assert.ok(registered instanceof Promise);
  await registered;
  assert.deepEqual(logs,[["OKX_DEMO_CRON_FAILED"]]);
 }finally{console.error=previousError;}
});

test("Worker allows only the authenticated read-only account health route while Demo execution is disabled",async()=>{
 const response=await worker.fetch(new Request("https://preview.invalid/api/demo/account/health"),{
  OKX_DEMO_EXECUTION_ENABLED:"false"
 });
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"DEMO_EXECUTION_UNAVAILABLE"});
});

test("Worker routes read-only risk diagnostics while Demo order writes remain disabled",async()=>{
 const response=await worker.fetch(new Request("https://preview.invalid/api/demo/risk/diagnostics"),{
  OKX_DEMO_EXECUTION_ENABLED:"false",OKX_DEMO_ORDER_WRITES_ENABLED:"false"
 });
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"DEMO_EXECUTION_UNAVAILABLE"});
});

test("Worker routes reviewer strategy backtest through Preview auth while execution is disabled",async()=>{
 const response=await worker.fetch(new Request("https://preview.invalid/api/demo/strategy/backtest?instrumentId=BTC-USDT-SWAP"),{
  OKX_DEMO_EXECUTION_ENABLED:"false"
 });
 // 404 would mean the Worker gate blocked the route; 503 is the runtime's
 // generic fail-closed response because this test intentionally omits OAuth config.
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"DEMO_EXECUTION_UNAVAILABLE"});
});
