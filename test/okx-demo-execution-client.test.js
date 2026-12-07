import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoExecutionClient } from "../src/okx-demo-execution-client.js";

const now=1800000000000;
const body=JSON.stringify({
 instId:"BTC-USDT-SWAP",tdMode:"isolated",clOrdId:"demoOrder0001",side:"buy",
 ordType:"limit",px:"50000.0",sz:"1",
 attachAlgoOrds:[{attachAlgoClOrdId:"demoProtect0001",tpTriggerPx:"52000.0",tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"49000.0",slTriggerPxType:"mark",slOrdPx:"-1"}]
});
const headers={
 "OK-ACCESS-KEY":"demo-key","OK-ACCESS-SIGN":"signed-value",
 "OK-ACCESS-TIMESTAMP":"2026-12-01T00:00:00.000Z",
 "OK-ACCESS-PASSPHRASE":"demo-passphrase",
 "x-simulated-trading":"1","content-type":"application/json"
};
const policy={maxAggregateExposureUsdt:50,maxConcurrentPositions:2,maxSnapshotAgeMs:5000,maxMarketDataAgeMs:5000,maxPositionNotionalUsdt:25};
const signerAuthority=Object.freeze({trustedExecutionClient:true});
const instrumentMetadata={instrumentId:"BTC-USDT-SWAP",instType:"SWAP",ctType:"linear",ctVal:"0.0001",
 ctValCcy:"BTC",settleCcy:"USDT",lotSz:"1",minSz:"1",tickSz:"0.1"};
function setup({fetchImpl,signerOverride,marketDataTimestamp=now,leverageResult}={}){
 const calls={claims:[],outcomes:[],requests:[]};
 const proposal={mode:"demo",product:"SWAP",accountScopeId:"scope-a",instrumentId:"BTC-USDT-SWAP",
  direction:"long",positionMode:"net_mode",marginMode:"isolated",orderType:"limit",leverage:2,
  clientOrderId:"demoOrder0001",algoClientOrderId:"demoProtect0001",
  sz:"1",px:"50000.0",markPrice:"50000.0",slTriggerPx:"49000.0",tpTriggerPx:"52000.0",
  instrumentMetadata,orderBodyJson:body,marketDataTimestamp};
 const ledger={
  async getIntent(id){return {intent_id:id,state:"APPROVED",fingerprint:"a".repeat(64),proposal,risk_policy_json:JSON.stringify(policy)};},
  async claimSubmission(input){calls.claims.push(input);return {claimed:true,state:"SUBMITTING",clOrdId:"demoOrder0001"};},
  async recordSubmissionOutcome(input){calls.outcomes.push(input);return {intentId:input.intentId,state:input.outcome};}
 };
 const signer=signerOverride||{mode:"demo",writeEnabled:true,async signOrder(input){
  assert.equal(input.method,"POST");assert.equal(input.path,"/api/v5/trade/order");assert.equal(input.body,body);
  assert.equal(input.proposal.instrumentId,"BTC-USDT-SWAP");
  assert.equal(input.authority,signerAuthority);
  assert.equal("instrument" in input,false);
  assert.equal("positionMode" in input,false);
  assert.equal("maxNotionalUsdt" in input,false);
  return {mode:"demo",writeEnabled:true,method:"POST",path:"/api/v5/trade/order",body,headers};
 }};
 const client=createOkxDemoExecutionClient({
  mode:"demo",writeEnabled:true,signer,signerAuthority,ledger,
  getReconciledState:async()=>({mode:"demo",readOnly:true,source:"OKX_DEMO_RECONCILIATION",accountSnapshotTimestamp:now,openPositions:[]}),
  getLeverageInfo:async instId=>leverageResult||({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data:[{instId,mgnMode:"isolated",posSide:"net",lever:"2"}]}),
  policy,
  fetchImpl:async(url,options)=>{calls.requests.push({url,options});return fetchImpl?fetchImpl(url,options):{
   status:200,ok:true,headers:{get:name=>name==="content-type"?"application/json":null},
   async arrayBuffer(){return new TextEncoder().encode(JSON.stringify({code:"0",data:[{sCode:"0",clOrdId:"demoOrder0001",ordId:"order-123"}]})).buffer;}
  };},
  clock:()=>now,timeoutMs:500
 });
 return {client,calls};
}
test("submits one exact signed Demo POST and durably records exchange acknowledgement",async()=>{
 const {client,calls}=setup();
 const result=await client.submitApprovedIntent({intentId:"intent-1",fingerprint:"a".repeat(64)});
 assert.deepEqual(result,{submitted:true,status:"ACKNOWLEDGED",intentId:"intent-1",exchangeOrderId:"order-123"});
 assert.equal(calls.requests.length,1);
 assert.equal(calls.requests[0].url,"https://openapi.okx.com/api/v5/trade/order");
 assert.equal(calls.requests[0].options.method,"POST");
 assert.equal(calls.requests[0].options.headers["x-simulated-trading"],"1");
 assert.equal(calls.requests[0].options.body,body);
 assert.equal(calls.claims.length,1);
 assert.equal(calls.outcomes[0].outcome,"ACKNOWLEDGED");
});

test("stale approved market data is rejected before the durable submission claim",async()=>{
 const {client,calls}=setup({marketDataTimestamp:now-6000});
 await assert.rejects(()=>client.submitApprovedIntent({intentId:"intent-stale",fingerprint:"a".repeat(64)}),/APPROVED_MARKET_DATA_STALE/);
 assert.equal(calls.claims.length,0);
 assert.equal(calls.requests.length,0);
 assert.equal(calls.outcomes.length,0);
});

test("rejects actual isolated leverage mismatch before claiming or submitting",async()=>{
 const {client,calls}=setup({leverageResult:{mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",
  data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"3"}]}});
 await assert.rejects(()=>client.submitApprovedIntent({intentId:"intent-leverage",fingerprint:"a".repeat(64)}),/APPROVED_LEVERAGE_MISMATCH/);
 assert.equal(calls.claims.length,0);
 assert.equal(calls.requests.length,0);
 assert.equal(calls.outcomes.length,0);
});
test("network failure after POST starts records UNKNOWN and never retries",async()=>{
 const {client,calls}=setup({fetchImpl:async()=>{throw new Error("connection reset");}});
 const result=await client.submitApprovedIntent({intentId:"intent-2",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"UNKNOWN_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,1);
 assert.equal(calls.outcomes.length,1);
 assert.equal(calls.outcomes[0].outcome,"UNKNOWN");
});
test("local signer failure remains UNKNOWN until read-only reconciliation proves no order exists",async()=>{
 const signer={mode:"demo",writeEnabled:true,async signOrder(){throw new Error("signing failed");}};
 const {client,calls}=setup({signerOverride:signer});
 const result=await client.submitApprovedIntent({intentId:"intent-3",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"LOCAL_SIGNING_FAILED_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,0);
 assert.equal(calls.outcomes[0].outcome,"UNKNOWN");
});

test("exchange error response remains UNKNOWN until independent order lookup",async()=>{
 const {client,calls}=setup({fetchImpl:async()=>({
  status:200,ok:true,headers:{get:name=>name==="content-type"?"application/json":null},
  async arrayBuffer(){return new TextEncoder().encode(JSON.stringify({code:"1",msg:"exchange rejected",data:[{sCode:"51000",sMsg:"invalid"}]})).buffer;}
 })});
 const result=await client.submitApprovedIntent({intentId:"intent-exchange-error",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"EXCHANGE_REJECTION_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,1);
 assert.equal(calls.outcomes.at(-1).outcome,"UNKNOWN");
});

test("rejects a signer result without the Demo header before network access",async()=>{
 const signer={mode:"demo",writeEnabled:true,async signOrder(){return {mode:"demo",writeEnabled:true,method:"POST",path:"/api/v5/trade/order",body,headers:{...headers,"x-simulated-trading":"0"}};}};
 const {client,calls}=setup({signerOverride:signer});
 const result=await client.submitApprovedIntent({intentId:"intent-4",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"LOCAL_SIGNING_FAILED_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,0);
 assert.equal(calls.outcomes[0].outcome,"UNKNOWN");
});
