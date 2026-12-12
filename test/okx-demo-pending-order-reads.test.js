import test from "node:test";
import assert from "node:assert/strict";
import { createOkxDemoWorkerAccountClient } from "../src/okx-demo-worker-account-client.js";

const taggedResponse=data=>new Response(JSON.stringify({code:"0",data}),{
 status:200,headers:{"content-type":"application/json"}
});
function clientFor(fetchImpl){
 const calls=[];
 const client=createOkxDemoWorkerAccountClient({
  mode:"demo",readOnly:true,
  signer:{mode:"demo",readOnly:true,async signGet(path){calls.push(path);return {"x-simulated-trading":"1"};}},
  fetchImpl,timeoutMs:1000
 });
 return {client,calls};
}
const order={instType:"SWAP",instId:"BTC-USDT-SWAP",ordId:"123456789",clOrdId:"",
 state:"live",side:"sell",posSide:"long",tdMode:"isolated",reduceOnly:"true",
 cTime:"1800000000000",uTime:"1800000000000"};
const algo={instType:"SWAP",instId:"BTC-USDT-SWAP",algoId:"223456789",algoClOrdId:"",
 ordType:"conditional",state:"live",side:"sell",posSide:"long",tdMode:"isolated",
 reduceOnly:"true",cTime:"1800000000000",uTime:"1800000000000"};

test("reads pending standard orders with fixed Demo GET and preserves anonymous orders for conflict checks",async()=>{
 const {client,calls}=clientFor(async()=>taggedResponse([order]));
 const result=await client.getPendingOrders("BTC-USDT-SWAP");
 assert.equal(result.readOnly,true);assert.equal(result.data[0].clOrdId,"");
 assert.equal(calls[0],"/api/v5/trade/orders-pending?instType=SWAP&instId=BTC-USDT-SWAP&limit=100");
});
test("reads pending algo orders by explicit supported algo type",async()=>{
 const {client,calls}=clientFor(async()=>taggedResponse([algo]));
 const result=await client.getPendingAlgoOrders({instId:"BTC-USDT-SWAP",ordType:"conditional"});
 assert.equal(result.data[0].algoId,"223456789");
 assert.equal(calls[0],"/api/v5/trade/orders-algo-pending?instType=SWAP&instId=BTC-USDT-SWAP&ordType=conditional&limit=100");
});
test("fails closed when pending list may be truncated at 100 records",async()=>{
 const {client}=clientFor(async()=>taggedResponse(Array.from({length:100},(_,i)=>({...order,ordId:String(123456789+i)}))));
 await assert.rejects(()=>client.getPendingOrders("BTC-USDT-SWAP"),/OKX_DEMO_PENDING_ORDERS_INVALID_OR_INCOMPLETE/);
});
test("rejects malformed, cross-margin or unsupported pending records",async()=>{
 const malformed=clientFor(async()=>taggedResponse([{...order,tdMode:"cross"}]));
 await assert.rejects(()=>malformed.client.getPendingOrders("BTC-USDT-SWAP"),/OKX_DEMO_PENDING_ORDERS_INVALID_OR_INCOMPLETE/);
 const malformedAlgo=clientFor(async()=>taggedResponse([{...algo,state:"effective"}]));
 await assert.rejects(()=>malformedAlgo.client.getPendingAlgoOrders({instId:"BTC-USDT-SWAP",ordType:"conditional"}),/OKX_DEMO_PENDING_ALGO_ORDERS_INVALID_OR_INCOMPLETE/);
 await assert.rejects(()=>malformed.client.getPendingAlgoOrders({instId:"BTC-USDT-SWAP",ordType:"unknown"}),/INVALID_PENDING_ALGO_TYPE/);
});
test("rejects unsupported instrument before network access",async()=>{
 const {client,calls}=clientFor(async()=>taggedResponse([]));
 await assert.rejects(()=>client.getPendingOrders("DOGE-USDT-SWAP"),/INSTRUMENT_NOT_ALLOWED/);
 assert.equal(calls.length,0);
});
