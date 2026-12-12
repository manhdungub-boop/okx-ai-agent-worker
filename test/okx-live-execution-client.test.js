import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveExecutionClient } from "../src/okx-live-execution-client.js";

const now=1800000000000;
const body=JSON.stringify({
 instId:"BTC-USDT-SWAP",tdMode:"isolated",clOrdId:"liveOrder0001",side:"buy",
 ordType:"limit",px:"50000.0",sz:"1",
 attachAlgoOrds:[{attachAlgoClOrdId:"liveProtect0001",tpTriggerPx:"52000.0",tpTriggerPxType:"mark",tpOrdPx:"-1",slTriggerPx:"49000.0",slTriggerPxType:"mark",slOrdPx:"-1"}]
});
const headers={
 "OK-ACCESS-KEY":"live-key","OK-ACCESS-SIGN":"signed-value",
 "OK-ACCESS-TIMESTAMP":"2026-12-01T00:00:00.000Z",
 "OK-ACCESS-PASSPHRASE":"live-passphrase",
 "content-type":"application/json"
};
const policy={maxAggregateExposureUsdt:50,maxConcurrentPositions:2,maxMarketDataAgeMs:5000,maxPositionNotionalUsdt:25};
const signerAuthority=Object.freeze({trustedExecutionClient:true});
const instrumentMetadata={instrumentId:"BTC-USDT-SWAP",instType:"SWAP",ctType:"linear",ctVal:"0.0001",
 ctValCcy:"BTC",settleCcy:"USDT",lotSz:"1",minSz:"1",tickSz:"0.1"};
function setup({fetchImpl,signerOverride,marketDataTimestamp=now,leverageResult,marketSnapshot,getReconciledStateOverride,getLeverageInfoOverride}={}){
 const calls={claims:[],outcomes:[],requests:[],marketSnapshots:[],readOrder:[],events:[]};
 const proposal={mode:"live",product:"SWAP",accountScopeId:"scope-a",instrumentId:"BTC-USDT-SWAP",
  direction:"long",positionMode:"net_mode",marginMode:"isolated",orderType:"limit",leverage:2,
  clientOrderId:"liveOrder0001",algoClientOrderId:"liveProtect0001",
  sz:"1",px:"50000.0",markPrice:"50000.0",slTriggerPx:"49000.0",tpTriggerPx:"52000.0",
  instrumentMetadata,orderBodyJson:body,marketDataTimestamp};
 const ledger={
  async getIntent(id){return {intent_id:id,state:"APPROVED",fingerprint:"a".repeat(64),proposal,risk_policy_json:JSON.stringify(policy)};},
  async claimSubmission(input){calls.events.push("claim");calls.claims.push(input);return {claimed:true,state:"SUBMITTING",clOrdId:"liveOrder0001"};},
  async recordSubmissionOutcome(input){calls.outcomes.push(input);return {intentId:input.intentId,state:input.outcome};}
 };
 const signer=signerOverride||{mode:"live",writeEnabled:true,async signOrder(input){
  assert.equal(input.method,"POST");assert.equal(input.path,"/api/v5/trade/order");assert.equal(input.body,body);
  assert.equal(input.proposal.instrumentId,"BTC-USDT-SWAP");
  assert.equal(input.authority,signerAuthority);
  assert.equal("instrument" in input,false);
  assert.equal("positionMode" in input,false);
  assert.equal("maxNotionalUsdt" in input,false);
  return {mode:"live",writeEnabled:true,method:"POST",path:"/api/v5/trade/order",body,headers};
 }};
 const client=createOkxLiveExecutionClient({
  mode:"live",writeEnabled:true,signer,signerAuthority,ledger,
  getReconciledState:getReconciledStateOverride|| (async()=>{calls.readOrder.push("account");return {mode:"live",readOnly:true,source:"OKX_LIVE_RECONCILIATION",reconciled:true,accountSnapshotTimestamp:now,equityUsdt:50,openPositions:[],openOrders:[],dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0};}),
  getLeverageInfo:getLeverageInfoOverride|| (async instId=>{calls.readOrder.push("leverage");return leverageResult||({mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",data:[{instId,mgnMode:"isolated",posSide:"net",lever:"2"}]});}),
  getMarketSnapshot:async instId=>{calls.readOrder.push("market");calls.events.push("market");calls.marketSnapshots.push(instId);return marketSnapshot||{instrumentId:instId,bidPrice:49999,askPrice:50001,markPrice:50000,marketDataTimestamp:now,source:"OKX_PUBLIC_REST",authenticated:false};},
  policy,maxSnapshotAgeMs:5000,
  fetchImpl:async(url,options)=>{calls.requests.push({url,options});return fetchImpl?fetchImpl(url,options):{
   status:200,ok:true,headers:{get:name=>name==="content-type"?"application/json":null},
   async arrayBuffer(){return new TextEncoder().encode(JSON.stringify({code:"0",data:[{sCode:"0",clOrdId:"liveOrder0001",ordId:"order-123"}]})).buffer;}
  };},
  clock:()=>now,timeoutMs:500
 });
 return {client,calls};
}
test("submits one exact signed Live POST and durably records exchange acknowledgement",async()=>{
 const {client,calls}=setup();
 const result=await client.submitApprovedIntent({intentId:"intent-1",fingerprint:"a".repeat(64)});
 assert.deepEqual(result,{submitted:true,status:"ACKNOWLEDGED",intentId:"intent-1",exchangeOrderId:"order-123"});
 assert.equal(calls.requests.length,1);
 assert.deepEqual(calls.marketSnapshots,["BTC-USDT-SWAP"]);
 assert.deepEqual(calls.readOrder,["account","leverage","market"]);
 assert.equal(calls.requests[0].url,"https://openapi.okx.com/api/v5/trade/order");
 assert.equal(calls.requests[0].options.method,"POST");
 assert.equal(calls.requests[0].options.headers["x-simulated-trading"],undefined);
 assert.equal(calls.requests[0].options.body,body);
 assert.equal(calls.claims.length,1);
 assert.equal(calls.claims[0].policy.maxSnapshotAgeMs,5000);
 assert.equal(calls.outcomes[0].outcome,"ACKNOWLEDGED");
});

test("stale approved market data is rejected before the durable submission claim",async()=>{
 const {client,calls}=setup({marketDataTimestamp:now-6000});
 await assert.rejects(()=>client.submitApprovedIntent({intentId:"intent-stale",fingerprint:"a".repeat(64)}),/APPROVED_MARKET_DATA_STALE/);
 assert.equal(calls.claims.length,0);
 assert.equal(calls.requests.length,0);
 assert.equal(calls.outcomes.length,0);
});

test("waits for both private reads to finish in either completion order before quote and claim",async()=>{
 const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
 const accountValue={mode:"live",readOnly:true,source:"OKX_LIVE_RECONCILIATION",reconciled:true,
  accountSnapshotTimestamp:now,equityUsdt:50,openPositions:[],openOrders:[],
  dailyRealizedLossUsdt:0,weeklyRealizedLossUsdt:0,strategyDrawdownUsdt:0};
 const leverageValue={mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",
  data:[{instId:"BTC-USDT-SWAP",mgnMode:"isolated",posSide:"net",lever:"2"}]};
 for(const first of ["account","leverage"]){
  const account=deferred(),leverage=deferred();
  const {client,calls}=setup({
   getReconciledStateOverride:()=>account.promise,
   getLeverageInfoOverride:()=>leverage.promise
  });
  const pending=client.submitApprovedIntent({intentId:"intent-final-quote-"+first,fingerprint:"a".repeat(64)});
  await Promise.resolve();
  assert.equal(calls.marketSnapshots.length,0);
  assert.equal(calls.claims.length,0);
  if(first==="account") account.resolve(accountValue); else leverage.resolve(leverageValue);
  await Promise.resolve();
  assert.equal(calls.marketSnapshots.length,0);
  assert.equal(calls.claims.length,0);
  if(first==="account") leverage.resolve(leverageValue); else account.resolve(accountValue);
  await pending;
  assert.deepEqual(calls.marketSnapshots,["BTC-USDT-SWAP"]);
  assert.equal(calls.claims.length,1);
  assert.deepEqual(calls.events,["market","claim"]);
 }
});

test("rejects a stale current market quote before claim or POST",async()=>{
 const {client,calls}=setup({marketSnapshot:{instrumentId:"BTC-USDT-SWAP",bidPrice:49999,askPrice:50001,markPrice:50000,marketDataTimestamp:now-6000,source:"OKX_PUBLIC_REST",authenticated:false}});
 await assert.rejects(()=>client.submitApprovedIntent({intentId:"intent-stale-quote",fingerprint:"a".repeat(64)}),/APPROVED_MARKET_SNAPSHOT_STALE/);
 assert.equal(calls.claims.length,0);assert.equal(calls.requests.length,0);assert.equal(calls.outcomes.length,0);
});

test("rejects a fresh mark price that has crossed either attached protective trigger",async()=>{
 for(const markPrice of [49000,52000]){
  const {client,calls}=setup({marketSnapshot:{instrumentId:"BTC-USDT-SWAP",bidPrice:markPrice-1,askPrice:markPrice+1,markPrice,marketDataTimestamp:now,source:"OKX_PUBLIC_REST",authenticated:false}});
  await assert.rejects(()=>client.submitApprovedIntent({intentId:"intent-protection-crossed",fingerprint:"a".repeat(64)}),/APPROVED_MARKET_PROTECTIVE_LEVEL_CROSSED/);
  assert.equal(calls.claims.length,0);assert.equal(calls.requests.length,0);assert.equal(calls.outcomes.length,0);
 }
});

test("rejects untrusted, wrong-instrument and regressed current market snapshots",async()=>{
 const cases=[
  {instrumentId:"BTC-USDT-SWAP",bidPrice:49999,askPrice:50001,markPrice:50000,marketDataTimestamp:now,source:"UNTRUSTED",authenticated:false},
  {instrumentId:"ETH-USDT-SWAP",bidPrice:49999,askPrice:50001,markPrice:50000,marketDataTimestamp:now,source:"OKX_PUBLIC_REST",authenticated:false},
  {instrumentId:"BTC-USDT-SWAP",bidPrice:49999,askPrice:50001,markPrice:50000,marketDataTimestamp:now-1,source:"OKX_PUBLIC_REST",authenticated:false}
 ];
 for(const marketSnapshot of cases){
  const {client,calls}=setup({marketDataTimestamp:now-0,marketSnapshot});
  await assert.rejects(()=>client.submitApprovedIntent({intentId:"intent-untrusted-quote",fingerprint:"a".repeat(64)}));
  assert.equal(calls.claims.length,0);assert.equal(calls.requests.length,0);
 }
});

test("rejects actual isolated leverage mismatch before claiming or submitting",async()=>{
 const {client,calls}=setup({leverageResult:{mode:"live",readOnly:true,source:"OKX_LIVE_PRIVATE_READ",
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
 const signer={mode:"live",writeEnabled:true,async signOrder(){throw new Error("signing failed");}};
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

test("rejects a Live signer result carrying the Demo simulated-trading header before network access",async()=>{
 const signer={mode:"live",writeEnabled:true,async signOrder(){return {mode:"live",writeEnabled:true,method:"POST",path:"/api/v5/trade/order",body,headers:{...headers,"x-simulated-trading":"1"}};}};
 const {client,calls}=setup({signerOverride:signer});
 const result=await client.submitApprovedIntent({intentId:"intent-4",fingerprint:"a".repeat(64)});
 assert.equal(result.status,"LOCAL_SIGNING_FAILED_REQUIRES_READ_ONLY_RECONCILIATION");
 assert.equal(calls.requests.length,0);
 assert.equal(calls.outcomes[0].outcome,"UNKNOWN");
});


test("Live execution client cannot be constructed unless Live writes are explicitly enabled", () => {
  const {client}=setup();
  assert.equal(client.mode,"live");
  assert.throws(() => createOkxLiveExecutionClient({mode:"live",writeEnabled:false}),/LIVE_ORDER_WRITES_DISABLED/);
  assert.throws(() => createOkxLiveExecutionClient({mode:"demo",writeEnabled:true}),/LIVE_MODE_REQUIRED/);
});


test("manual redirect handling rejects every 3xx without following or retrying the Live order POST",async()=>{
 for(const status of [301,302,303,307,308]){
  const {client,calls}=setup({fetchImpl:async(_url,options)=>{
   assert.equal(options.redirect,"manual");
   return {status,ok:false,headers:{get:name=>name.toLowerCase()==="location"?"https://untrusted.example/redirect":null}};
  }});
  const result=await client.submitApprovedIntent({intentId:`intent-redirect-${status}`,fingerprint:"a".repeat(64)});
  assert.equal(result.status,"UNKNOWN_REQUIRES_READ_ONLY_RECONCILIATION");
  assert.equal(calls.requests.length,1);
  assert.equal(calls.requests[0].options.redirect,"manual");
  assert.equal(calls.outcomes.length,1);
  assert.equal(calls.outcomes[0].outcome,"UNKNOWN");
 }
});
