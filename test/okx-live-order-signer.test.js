import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { createOkxLiveOrderSigner } from "../src/okx-live-order-signer.js";

const authority=Object.freeze({});
const credentials={apiKey:"live-key",secretKey:"live-secret",passphrase:"live-pass"};
const order={
  instId:"BTC-USDT-SWAP",tdMode:"isolated",clOrdId:"liveOrder0001",
  side:"buy",ordType:"limit",px:"50000",sz:"1",
  attachAlgoOrds:[{
    attachAlgoClOrdId:"liveProtect001",tpTriggerPx:"52000",
    tpTriggerPxType:"mark",tpOrdPx:"-1",
    slTriggerPx:"49000",slTriggerPxType:"mark",slOrdPx:"-1"
  }]
};
const body=JSON.stringify(order);
const make=overrides=>createOkxLiveOrderSigner({
  mode:"live",writeEnabled:true,...credentials,signingAuthority:authority,
  cryptoProvider:webcrypto,clock:()=>1800000000000,...overrides
});

test("Live signer signs only the exact protected isolated limit order endpoint",async()=>{
  const signed=await make().signOrder({method:"POST",path:"/api/v5/trade/order",body,authority});
  const expected=createHmac("sha256",credentials.secretKey)
    .update("2027-01-15T08:00:00.000ZPOST/api/v5/trade/order"+body).digest("base64");
  assert.equal(signed.headers["OK-ACCESS-SIGN"],expected);
  assert.equal(signed.headers["OK-ACCESS-KEY"],credentials.apiKey);
  assert.equal(signed.headers["OK-ACCESS-PASSPHRASE"],credentials.passphrase);
  assert.equal(signed.headers["x-simulated-trading"],undefined);
  assert.equal(signed.body,body);
  assert.equal(signed.mode,"live");
});

test("Live signer fails closed without explicit write enablement or private authority",async()=>{
  assert.throws(()=>make({mode:"demo"}),/LIVE_MODE_REQUIRED/);
  assert.throws(()=>make({writeEnabled:false}),/LIVE_ORDER_WRITES_DISABLED/);
  assert.throws(()=>createOkxLiveOrderSigner({mode:"live",writeEnabled:true,...credentials}),/LIVE_SIGNING_AUTHORITY_REQUIRED/);
  await assert.rejects(make().signOrder({method:"POST",path:"/api/v5/trade/order",body}),/LIVE_SIGNING_AUTHORITY_REQUIRED/);
  await assert.rejects(make().signOrder({method:"POST",path:"/api/v5/trade/order",body,authority:{}}),/LIVE_SIGNING_AUTHORITY_REQUIRED/);
});

test("Live signer rejects non-order endpoints, arbitrary paths and noncanonical bodies",async()=>{
  const signer=make();
  await assert.rejects(signer.signOrder({method:"POST",path:"/api/v5/asset/transfer",body,authority}),/WRITE_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signOrder({method:"POST",path:"/api/v5/trade/cancel-order",body,authority}),/WRITE_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signOrder({method:"GET",path:"/api/v5/account/balance",body,authority}),/WRITE_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signOrder({method:"POST",path:"/api/v5/trade/order",body:JSON.stringify(order,null,2),authority}),/BODY_NOT_CANONICAL/);
});

test("Live signer rejects market, cross-margin, unsupported instruments and missing protection",async()=>{
  const signer=make();
  for(const invalid of [
    {...order,ordType:"market"},
    {...order,tdMode:"cross"},
    {...order,instId:"DOGE-USDT-SWAP"},
    {...order,attachAlgoOrds:[]},
    {...order,withdrawal:true}
  ]) await assert.rejects(signer.signOrder({method:"POST",path:"/api/v5/trade/order",body:JSON.stringify(invalid),authority}));
});


test("Live signer permits FOK only with explicit cancel_taker STP", async () => {
  const signer = make();
  const fokOrder = { ...order, ordType: "fok", stpMode: "cancel_taker" };
  const signed = await signer.signOrder({
    method: "POST", path: "/api/v5/trade/order",
    body: JSON.stringify(fokOrder), authority
  });
  assert.equal(signed.body, JSON.stringify(fokOrder));
  await assert.rejects(signer.signOrder({
    method: "POST", path: "/api/v5/trade/order",
    body: JSON.stringify({ ...fokOrder, stpMode: "cancel_both" }), authority
  }), /BODY_NOT_ALLOWED/);
  await assert.rejects(signer.signOrder({
    method: "POST", path: "/api/v5/trade/order",
    body: JSON.stringify({ ...fokOrder, stpMode: undefined }), authority
  }), /BODY_NOT_ALLOWED/);
});
