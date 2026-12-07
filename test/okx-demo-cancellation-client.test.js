import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoCancellationClient } from "../src/okx-demo-cancellation-client.js";

const now=1800000000000;
const fingerprint="a".repeat(64);
const intent={
 state:"ACKNOWLEDGED",fingerprint,exchange_order_id:"exchange-1",
 proposal:{
  mode:"demo",product:"SWAP",instrumentId:"BTC-USDT-SWAP",
  clientOrderId:"client-1",algoClientOrderId:"algo-1",
  direction:"long",sz:"1",px:"20000"
 }
};
const order={
 instId:"BTC-USDT-SWAP",clOrdId:"client-1",ordId:"exchange-1",
 state:"live",accFillSz:"0",sz:"1",px:"20000",side:"buy",
 tdMode:"isolated",ordType:"limit",uTime:String(now),
 attachAlgoClOrdId:"algo-1"
};
const tagged=data=>({mode:"demo",readOnly:true,source:"OKX_DEMO_PRIVATE_REST",data});
function fixture(overrides={}) {
 const calls={fetch:0,freeze:[],outcomes:[],verified:[],reconciles:0,claims:0};
 const authority=Object.freeze({});
 const ledger={
  getIntent:async()=>intent,
  claimCancellation:async input=>{calls.claims++;assert.equal(input.parentOrder.ordId,"exchange-1");return {claimed:true,status:"CLAIMED",operationId:"op-1",exchangeOrderId:"exchange-1"};},
  recordCancellationOutcome:async input=>{calls.outcomes.push(input);return {status:input.outcome};},
  recordCancellationVerification:async input=>{calls.verified.push(input);return {status:"VERIFIED_TERMINAL"};},
  freezeScope:async input=>{calls.freeze.push(input);return {frozen:true};},
  deferReconciliation:async()=>({})
 };
 const accountClient={
  mode:"demo",readOnly:true,
  getOrderByClientId:async()=>tagged([...(overrides.orders??[order])]),
  getAlgoOrderByClientId:async()=>tagged([...(overrides.algos??[])])
 };
 const signer={
  mode:"demo",writeEnabled:true,
  signCancelOrder:async input=>({
   mode:"demo",writeEnabled:true,method:"POST",path:"/api/v5/trade/cancel-order",body:input.body,
   headers:{"x-simulated-trading":"1","content-type":"application/json",
    "OK-ACCESS-KEY":"demo-key","OK-ACCESS-SIGN":"signed",
    "OK-ACCESS-TIMESTAMP":"2026-12-08T00:00:00.000Z","OK-ACCESS-PASSPHRASE":"demo-pass"}
  })
 };
 const terminalObservation={
  verified:true,state:"CANCELED",clOrdId:"client-1",observedAt:now,
  exchangeOrderUpdatedAt:now,accountSnapshotAt:now,filledSize:"0",
  parentTerminal:true,positionReconciled:true,protectionVerified:false,positionNotionalUsdt:0
 };
 const reconciler={mode:"demo",readOnly:true,reconcileIntent:async()=>{calls.reconciles++;return overrides.reconciliation??{state:"CANCELED",observation:terminalObservation};}};
 const fetchImpl=async(url,init)=>{
  calls.fetch++;calls.url=url;calls.init=init;
  if(overrides.fetchError)throw new Error("network lost");
  return new Response(JSON.stringify(overrides.response??{
   code:"0",data:[{sCode:"0",clOrdId:"client-1",ordId:"exchange-1"}]
  }),{status:200,headers:{"content-type":"application/json"}});
 };
 const client=createOkxDemoCancellationClient({
  mode:"demo",writeEnabled:true,signer,signerAuthority:authority,ledger,
  accountClient,reconciler,fetchImpl,clock:()=>now,timeoutMs:1000
 });
 return {client,calls};
}

test("cancels one unfilled Demo parent once and verifies terminal state independently",async()=>{
 const {client,calls}=fixture();
 const result=await client.cancelUnfilledIntent({intentId:"intent-1",fingerprint});
 assert.equal(result.cancelled,true);
 assert.equal(result.status,"TERMINAL_STATE_VERIFIED");
 assert.equal(calls.claims,1);
 assert.equal(calls.fetch,1);
 assert.equal(calls.init.method,"POST");
 assert.equal(calls.init.headers["x-simulated-trading"],"1");
 assert.equal(calls.outcomes[0].outcome,"ACKNOWLEDGED");
 assert.equal(calls.verified[0].observation.state,"CANCELED");
});

test("partial fills are frozen for manual review without sending a cancel request",async()=>{
 const {client,calls}=fixture({orders:[{...order,state:"partially_filled",accFillSz:"0.1"}]});
 const result=await client.cancelUnfilledIntent({intentId:"intent-1",fingerprint});
 assert.equal(result.status,"PARTIAL_FILL_REQUIRES_MANUAL_REVIEW");
 assert.equal(calls.fetch,0);
 assert.equal(calls.claims,0);
 assert.equal(calls.freeze[0].reason,"CANCEL_PARTIAL_FILL_REQUIRES_MANUAL_REVIEW");
});

test("unexpected attached algo state fails closed before a network write",async()=>{
 const {client,calls}=fixture({algos:[{algoClOrdId:"algo-1",state:"live"}]});
 const result=await client.cancelUnfilledIntent({intentId:"intent-1",fingerprint});
 assert.equal(result.status,"UNEXPECTED_ATTACHED_ALGO_REQUIRES_REVIEW");
 assert.equal(calls.fetch,0);
 assert.equal(calls.claims,0);
});

test("ambiguous network outcome is recorded as UNKNOWN and reconciled without retry",async()=>{
 const {client,calls}=fixture({fetchError:true,reconciliation:{status:"ATTENTION_REQUIRED"}});
 const result=await client.cancelUnfilledIntent({intentId:"intent-1",fingerprint});
 assert.equal(result.status,"CANCEL_OUTCOME_UNKNOWN_SCOPE_FROZEN");
 assert.equal(calls.fetch,1);
 assert.equal(calls.outcomes[0].outcome,"UNKNOWN");
 assert.equal(calls.reconciles,1);
 assert.equal(calls.verified.length,0);
});

test("cancel API acknowledgement is not treated as terminal cancellation",async()=>{
 const {client,calls}=fixture({reconciliation:{state:"ACKNOWLEDGED",status:"RECONCILED"}});
 const result=await client.cancelUnfilledIntent({intentId:"intent-1",fingerprint});
 assert.equal(result.cancelled,false);
 assert.equal(result.status,"CANCEL_ACKNOWLEDGED_AWAITING_TERMINAL_READ");
 assert.equal(calls.outcomes[0].outcome,"ACKNOWLEDGED");
 assert.equal(calls.verified.length,0);
});
