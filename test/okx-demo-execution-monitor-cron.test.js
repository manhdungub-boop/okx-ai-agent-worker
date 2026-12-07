import test from "node:test";
import assert from "node:assert/strict";
import {runOkxDemoExecutionMonitorCron} from "../src/okx-demo-execution-monitor-cron.js";
const now=1800000000000;
test("execution monitor Cron stays inert until its dedicated Preview binding is configured",async()=>{
 const result=await runOkxDemoExecutionMonitorCron({OKX_DEMO_MODE:"demo"},()=>now);
 assert.equal(result.status,"NOT_CONFIGURED");
 assert.equal(result.mode,"demo");
 assert.equal(result.readOnly,true);
 assert.equal(result.exchangeOrderWrites,false);
});
test("execution monitor Cron rejects Live mode",async()=>{
 await assert.rejects(()=>runOkxDemoExecutionMonitorCron({OKX_DEMO_MODE:"live"},()=>now),/DEMO_MODE_REQUIRED/);
});
test("execution monitor Cron requires Demo credentials before making any exchange request",async()=>{
 const env={
  OKX_DEMO_MODE:"demo",OKX_DEMO_EXECUTION_SCOPE_ID:"demo-scope",
  OKX_DEMO_EXECUTION_LEDGER:{idFromName(){return "object-id";},get(){return {};}}
 };
 await assert.rejects(()=>runOkxDemoExecutionMonitorCron(env,()=>now),/OKX_DEMO_CREDENTIALS_REQUIRED/);
});
