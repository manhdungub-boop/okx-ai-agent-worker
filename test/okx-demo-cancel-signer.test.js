import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { createOkxDemoCancelSigner } from "../src/okx-demo-cancel-signer.js";

const proposal = Object.freeze({
  instrumentId: "BTC-USDT-SWAP",
  clientOrderId: "demoOrder0001",
  exchangeOrderId: "123456789"
});
const body = JSON.stringify({
  instId: "BTC-USDT-SWAP",
  clOrdId: "demoOrder0001",
  ordId: "123456789"
});
const authority = Object.freeze({});
const now = Date.parse("2026-12-01T00:00:00.000Z");
const config = {
  mode: "demo", writeEnabled: true, signingAuthority: authority,
  apiKey: "demo-api-key", secretKey: "demo-secret-key",
  passphrase: "demo-passphrase", cryptoProvider: webcrypto, clock: () => now
};

test("signs exact canonical cancel bytes for the fixed Demo endpoint", async () => {
  const signed = await createOkxDemoCancelSigner(config).signCancelOrder({
    method: "POST", path: "/api/v5/trade/cancel-order",
    body, proposal, authority
  });
  const expected = createHmac("sha256", config.secretKey)
    .update("2026-12-01T00:00:00.000ZPOST/api/v5/trade/cancel-order" + body)
    .digest("base64");
  assert.equal(signed.headers["OK-ACCESS-SIGN"], expected);
  assert.equal(signed.headers["x-simulated-trading"], "1");
  assert.equal(signed.headers["OK-ACCESS-KEY"], config.apiKey);
  assert.equal(signed.body, body);
  assert.equal(signed.mode, "demo");
  assert.equal(Object.isFrozen(signed.headers), true);
});

test("fails closed unless Demo order writes and signing capability are enabled", () => {
  assert.throws(() => createOkxDemoCancelSigner({ ...config, mode: "live" }), /DEMO_MODE_REQUIRED/);
  assert.throws(() => createOkxDemoCancelSigner({ ...config, writeEnabled: false }), /DEMO_ORDER_WRITES_DISABLED/);
  assert.throws(() => createOkxDemoCancelSigner({ ...config, apiKey: "" }), /OKX_DEMO_CREDENTIALS_REQUIRED/);
});

test("rejects arbitrary paths, methods and forged authority", async () => {
  const signer = createOkxDemoCancelSigner(config);
  await assert.rejects(signer.signCancelOrder({
    method: "POST", path: "/api/v5/trade/order", body, proposal, authority
  }), /CANCEL_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signCancelOrder({
    method: "GET", path: "/api/v5/trade/cancel-order", body, proposal, authority
  }), /CANCEL_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signCancelOrder({
    method: "POST", path: "/api/v5/trade/cancel-order", body, proposal,
    authority: {}
  }), /SIGNING_AUTHORITY_REQUIRED/);
});

test("rejects non-canonical bodies, extra fields and invalid instrument/order identifiers", async () => {
  const signer = createOkxDemoCancelSigner(config);
  const invalid = [
    JSON.stringify({ instId: "DOGE-USDT-SWAP", clOrdId: proposal.clientOrderId, ordId: proposal.exchangeOrderId }),
    JSON.stringify({ instId: proposal.instrumentId, clOrdId: "otherOrder", ordId: proposal.exchangeOrderId }),
    JSON.stringify({ instId: proposal.instrumentId, clOrdId: proposal.clientOrderId, ordId: "other" }),
    JSON.stringify({ instId: proposal.instrumentId, clOrdId: proposal.clientOrderId, ordId: proposal.exchangeOrderId, side: "buy" }),
    JSON.stringify({ instId: proposal.instrumentId, clOrdId: proposal.clientOrderId })
  ];
  for (const value of invalid) await assert.rejects(signer.signCancelOrder({
    method: "POST", path: "/api/v5/trade/cancel-order", body: value, proposal, authority
  }));
  await assert.rejects(signer.signCancelOrder({
    method: "POST", path: "/api/v5/trade/cancel-order",
    body: JSON.stringify(JSON.parse(body), null, 2), proposal, authority
  }), /CANCEL_BODY_NOT_CANONICAL/);
});

test("rejects a proposal that does not bind the exact instrument and exchange order", async () => {
  const signer = createOkxDemoCancelSigner(config);
  await assert.rejects(signer.signCancelOrder({
    method: "POST", path: "/api/v5/trade/cancel-order", body,
    proposal: { ...proposal, instrumentId: "ETH-USDT-SWAP" }, authority
  }), /CANCEL_INTENT_MISMATCH/);
});
