import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { createOkxLiveCancelSigner } from "../src/okx-live-cancel-signer.js";

const proposal = { instrumentId: "BTC-USDT-SWAP", clientOrderId: "liveOrder0001", exchangeOrderId: "123456789" };
const body = JSON.stringify({ instId: proposal.instrumentId, ordId: proposal.exchangeOrderId, clOrdId: proposal.clientOrderId });
const authority = Object.freeze({});
const now = Date.parse("2026-12-13T00:00:00.000Z");
const config = { mode: "live", cancelWriteEnabled: true, apiKey: "live-key", secretKey: "live-secret",
  passphrase: "live-pass", signingAuthority: authority, cryptoProvider: webcrypto, clock: () => now };

test("signs only canonical parent cancel bytes for the fixed Live endpoint", async () => {
  const signed = await createOkxLiveCancelSigner(config).signCancelOrder({ method: "POST", path: "/api/v5/trade/cancel-order", body, proposal, authority });
  const expected = createHmac("sha256", config.secretKey).update("2026-12-13T00:00:00.000ZPOST/api/v5/trade/cancel-order" + body).digest("base64");
  assert.equal(signed.headers["OK-ACCESS-SIGN"], expected);
  assert.equal(signed.mode, "live");
  assert.equal(signed.cancelWriteEnabled, true);
  assert.equal(signed.headers["x-simulated-trading"], undefined);
  assert.equal(Object.isFrozen(signed.headers), true);
});

test("requires the independent Live cancel flag and complete credentials", () => {
  assert.throws(() => createOkxLiveCancelSigner({ ...config, cancelWriteEnabled: false }), /LIVE_CANCEL_WRITES_DISABLED/);
  assert.throws(() => createOkxLiveCancelSigner({ ...config, mode: "demo" }), /LIVE_MODE_REQUIRED/);
  assert.throws(() => createOkxLiveCancelSigner({ ...config, apiKey: "" }), /OKX_LIVE_CREDENTIALS_REQUIRED/);
});

test("rejects every non-cancel path, non-POST method and forged authority", async () => {
  const signer = createOkxLiveCancelSigner(config);
  await assert.rejects(signer.signCancelOrder({ method: "POST", path: "/api/v5/trade/order", body, proposal, authority }), /CANCEL_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signCancelOrder({ method: "GET", path: "/api/v5/trade/cancel-order", body, proposal, authority }), /CANCEL_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signCancelOrder({ method: "POST", path: "/api/v5/trade/cancel-order", body, proposal, authority: {} }), /SIGNING_AUTHORITY_REQUIRED/);
});

test("rejects extra fields, noncanonical JSON, unsupported instruments and mismatched IDs", async () => {
  const signer = createOkxLiveCancelSigner(config);
  const invalid = [
    JSON.stringify({ ...JSON.parse(body), side: "buy" }),
    JSON.stringify({ instId: "DOGE-USDT-SWAP", ordId: proposal.exchangeOrderId, clOrdId: proposal.clientOrderId }),
    JSON.stringify({ instId: proposal.instrumentId, ordId: "other", clOrdId: proposal.clientOrderId }),
    JSON.stringify({ instId: proposal.instrumentId, ordId: proposal.exchangeOrderId, clOrdId: "other" }),
    JSON.stringify({ instId: proposal.instrumentId, clOrdId: proposal.clientOrderId })
  ];
  for (const value of invalid) await assert.rejects(signer.signCancelOrder({ method: "POST", path: "/api/v5/trade/cancel-order", body: value, proposal, authority }));
  await assert.rejects(signer.signCancelOrder({ method: "POST", path: "/api/v5/trade/cancel-order", body: JSON.stringify(JSON.parse(body), null, 2), proposal, authority }), /BODY_NOT_CANONICAL/);
});
