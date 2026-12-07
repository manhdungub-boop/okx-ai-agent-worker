import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { createOkxDemoOrderSigner } from "../src/okx-demo-order-signer.js";

const order = {
  instId: "BTC-USDT-SWAP",
  tdMode: "isolated",
  clOrdId: "demoOrder0001",
  side: "buy",
  ordType: "limit",
  px: "50000.0",
  sz: "1",
  attachAlgoOrds: [{
    attachAlgoClOrdId: "demoProtect0001",
    tpTriggerPx: "52000.0",
    tpTriggerPxType: "mark",
    tpOrdPx: "-1",
    slTriggerPx: "49000.0",
    slTriggerPxType: "mark",
    slOrdPx: "-1"
  }]
};
const body = JSON.stringify(order);
const instrument = {
  instrumentId:"BTC-USDT-SWAP",instType:"SWAP",ctType:"linear",
  ctVal:"0.0001",ctValCcy:"BTC",settleCcy:"USDT",
  lotSz:"1",minSz:"1",tickSz:"0.1"
};
const validationFor = value => ({
  instrumentId:value.instId,direction:value.side==="buy"?"long":"short",
  contracts:value.sz,entryPrice:value.px,markPrice:value.px,
  stopLossPrice:value.attachAlgoOrds?.[0]?.slTriggerPx,
  takeProfitPrice:value.attachAlgoOrds?.[0]?.tpTriggerPx,
  clientOrderId:value.clOrdId,
  attachAlgoClientOrderId:value.attachAlgoOrds?.[0]?.attachAlgoClOrdId,
  marginMode:value.tdMode,orderType:value.ordType
});
const signingAuthority = Object.freeze({});
const marketNow=Date.parse("2026-12-01T00:00:00.000Z");
const trustedMarketSnapshot={
  source:"OKX_PUBLIC_REST",authenticated:false,instrumentId:"BTC-USDT-SWAP",
  markPrice:50000,marketDataTimestamp:marketNow
};
const trustedMarketSnapshotProvider=async instrumentId=>({...trustedMarketSnapshot,instrumentId});
const config = {
  mode: "demo",
  signingAuthority,
  writeEnabled: true,
  apiKey: "demo-api-key",
  secretKey: "demo-secret-key",
  passphrase: "demo-passphrase",
  trustedPolicy:{instrument,positionMode:"net_mode",maxNotionalUsdt:25,maxMarketDataAgeMs:5000},
  trustedMarketSnapshotProvider,
  cryptoProvider: webcrypto,
  clock: () => marketNow
};
const signer = (instrumentMetadata=instrument,maxNotionalUsdt=25,marketProvider=trustedMarketSnapshotProvider) => createOkxDemoOrderSigner({
  ...config,
  trustedPolicy:{instrument:instrumentMetadata,positionMode:"net_mode",maxNotionalUsdt,maxMarketDataAgeMs:5000},
  trustedMarketSnapshotProvider:marketProvider
});
const sign = (value,instrumentMetadata=instrument,maxNotionalUsdt=25,marketProvider=trustedMarketSnapshotProvider) => signer(instrumentMetadata,maxNotionalUsdt,marketProvider).signOrder({
  method:"POST",path:"/api/v5/trade/order",body:JSON.stringify(value),
  proposal:validationFor(value),authority:signingAuthority
});

test("signs exact canonical order bytes for the fixed Demo endpoint and header", async () => {
  const result = await signer().signOrder({
    method:"POST",path:"/api/v5/trade/order",body,proposal:validationFor(order),authority:signingAuthority
  });
  const timestamp = "2026-12-01T00:00:00.000Z";
  const expected = createHmac("sha256", config.secretKey)
    .update(timestamp + "POST/api/v5/trade/order" + body)
    .digest("base64");
  assert.equal(result.headers["OK-ACCESS-SIGN"], expected);
  assert.equal(result.headers["OK-ACCESS-TIMESTAMP"], timestamp);
  assert.equal(result.headers["x-simulated-trading"], "1");
  assert.equal(result.headers["OK-ACCESS-KEY"], config.apiKey);
  assert.equal(result.body, body);
  assert.equal(result.mode, "demo");
  assert.equal(result.writeEnabled, true);
  assert.equal(Object.isFrozen(result.headers), true);
});

test("fails closed when not explicitly configured for Demo writes", () => {
  assert.throws(() => createOkxDemoOrderSigner({ ...config, mode: "live" }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => createOkxDemoOrderSigner({ ...config, writeEnabled: false }), /DEMO_ORDER_WRITES_DISABLED/);
  assert.throws(() => createOkxDemoOrderSigner({ ...config, apiKey: "" }), /OKX_DEMO_CREDENTIALS_REQUIRED/);
});

test("rejects arbitrary paths, methods and non-canonical body bytes", async () => {
  const instance = signer();
  await assert.rejects(instance.signOrder({ method: "GET", path: "/api/v5/account/balance", body, authority: signingAuthority }), /WRITE_PATH_NOT_ALLOWED/);
  await assert.rejects(instance.signOrder({ method: "POST", path: "/api/v5/trade/cancel-order", body, authority: signingAuthority }), /WRITE_PATH_NOT_ALLOWED/);
  await assert.rejects(instance.signOrder({ method: "POST", path: "/api/v5/trade/order", body: JSON.stringify(order, null, 2), authority: signingAuthority }), /BODY_NOT_CANONICAL/);
});

test("rejects unprotected, market, cross-margin, unknown-instrument and extra-field orders", async () => {
  const invalid = [
    { ...order, attachAlgoOrds: [] },
    { ...order, ordType: "market" },
    { ...order, tdMode: "cross" },
    { ...order, instId: "DOGE-USDT-SWAP" },
    { ...order, withdrawal: true }
  ];
  for (const value of invalid) await assert.rejects(sign(value));
});

test("rejects zero sizes while preserving tiny positive decimal strings", async () => {
  for (const sz of ["0", "0.0", "0.000"]) {
    await assert.rejects(sign({ ...order, sz }), /BODY_NOT_ALLOWED/);
  }
  await assert.doesNotReject(sign({ ...order, sz:"0.00000001" },{...instrument,lotSz:"0.00000001",minSz:"0.00000001"}));
});

test("rejects non-string identifiers and decimal fields before regex validation", async () => {
  const invalid = [
    { ...order, clOrdId: 123 },
    { ...order, px: 50000 },
    { ...order, sz: 1 },
    { ...order, attachAlgoOrds: [{ ...order.attachAlgoOrds[0], attachAlgoClOrdId: 123 }] },
    { ...order, attachAlgoOrds: [{ ...order.attachAlgoOrds[0], tpTriggerPx: 52000 }] },
    { ...order, attachAlgoOrds: [{ ...order.attachAlgoOrds[0], slTriggerPx: 49000 }] }
  ];
  for (const value of invalid) await assert.rejects(sign(value));
});


test("rejects zero-valued order and protection prices while preserving tiny positive decimals", async () => {
  for (const px of ["0", "0.0", "0.000"]) {
    await assert.rejects(sign({ ...order, px }), /BODY_NOT_ALLOWED/);
  }
  for (const field of ["tpTriggerPx", "slTriggerPx"]) {
    for (const value of ["0", "0.0", "0.000"]) {
      const algo = { ...order.attachAlgoOrds[0], [field]: value };
      await assert.rejects(sign({ ...order, attachAlgoOrds: [algo] }), /PROTECTION_INVALID/);
    }
  }
  const tinyOrder={
    ...order,px:"0.00000003",
    attachAlgoOrds:[{...order.attachAlgoOrds[0],tpTriggerPx:"0.00000004",slTriggerPx:"0.00000002"}]
  };
  const tinyMarket=async instrumentId=>({...trustedMarketSnapshot,instrumentId,markPrice:0.00000003});
  await assert.doesNotReject(sign(tinyOrder,{...instrument,ctVal:"1",tickSz:"0.00000001"},25,tinyMarket));
});


test("signer independently enforces builder increments, price ordering, notional cap and body binding",async()=>{
 await assert.rejects(sign(order,{...instrument,lotSz:"2",minSz:"2"}),/BELOW_MINIMUM_CONTRACT_SIZE|CONTRACT_SIZE_STEP_INVALID/);
 await assert.rejects(sign(order,instrument,1),/NOTIONAL_LIMIT_EXCEEDED/);
 await assert.rejects(sign({...order,px:"50000.05"}),/PRICE_TICK_INVALID|ORDER_BUILDER_MISMATCH/);
 await assert.rejects(sign({...order,attachAlgoOrds:[{...order.attachAlgoOrds[0],tpTriggerPx:"48000.0"}]}),/LONG_PROTECTIVE_PRICE_ORDER_INVALID|ORDER_BUILDER_MISMATCH/);
 const mismatched={...validationFor(order),entryPrice:"51000.0"};
 await assert.rejects(signer().signOrder({method:"POST",path:"/api/v5/trade/order",body,proposal:mismatched,authority:signingAuthority}),/ORDER_BUILDER_MISMATCH/);
});


test("signing capability is mandatory and cannot be forged",async()=>{
 const instance=signer();
 const valid={method:"POST",path:"/api/v5/trade/order",body,proposal:validationFor(order)};
 await assert.rejects(instance.signOrder(valid),/SIGNING_AUTHORITY_REQUIRED/);
 await assert.rejects(instance.signOrder({...valid,authority:{trustedExecutionClient:true}}),/SIGNING_AUTHORITY_REQUIRED/);
 await assert.doesNotReject(instance.signOrder({...valid,authority:signingAuthority}));
});

test("rejects stale, unauthenticated, or mismatched trusted market snapshots",async()=>{
 const stale=async instrumentId=>({...trustedMarketSnapshot,instrumentId,marketDataTimestamp:marketNow-6001});
 const authenticated=async instrumentId=>({...trustedMarketSnapshot,instrumentId,authenticated:true});
 const wrongInstrument=async instrumentId=>({...trustedMarketSnapshot,instrumentId:"ETH-USDT-SWAP"});
 await assert.rejects(sign(order,instrument,25,stale),/FRESH_PUBLIC_MARKET_SNAPSHOT_REQUIRED/);
 await assert.rejects(sign(order,instrument,25,authenticated),/FRESH_PUBLIC_MARKET_SNAPSHOT_REQUIRED/);
 await assert.rejects(sign(order,instrument,25,wrongInstrument),/FRESH_PUBLIC_MARKET_SNAPSHOT_REQUIRED/);
});

test("uses the fresh trusted mark price rather than the proposal's stale mark for notional",async()=>{
 const higherMark=async instrumentId=>({...trustedMarketSnapshot,instrumentId,markPrice:100000});
 const proposal={...validationFor(order),markPrice:"1"};
 const instance=signer(instrument,7,higherMark);
 await assert.rejects(instance.signOrder({
  method:"POST",path:"/api/v5/trade/order",body,proposal,authority:signingAuthority
 }),/NOTIONAL_LIMIT_EXCEEDED/);
});

test("per-order callers cannot override the signer trusted policy",async()=>{
 const instance=signer();
 await assert.doesNotReject(instance.signOrder({
  method:"POST",path:"/api/v5/trade/order",body,proposal:validationFor(order),
  instrument:{...instrument,lotSz:"2",minSz:"2"},
  positionMode:"long_short_mode",maxNotionalUsdt:100000,
  authority:signingAuthority
 }));
});

test("refuses to sign without builder validation context",async()=>{
 await assert.rejects(signer().signOrder({method:"POST",path:"/api/v5/trade/order",body,authority:signingAuthority}),/BUILDER_CONTEXT_REQUIRED/);
});

test("rejects malformed attached protection and duplicate client identifiers", async () => {
  const badProtection = {
    ...order,
    attachAlgoOrds: [{ ...order.attachAlgoOrds[0], slOrdPx: "0" }]
  };
  const duplicateId = {
    ...order,
    attachAlgoOrds: [{ ...order.attachAlgoOrds[0], attachAlgoClOrdId: order.clOrdId }]
  };
  for (const value of [badProtection, duplicateId]) await assert.rejects(sign(value));
});
