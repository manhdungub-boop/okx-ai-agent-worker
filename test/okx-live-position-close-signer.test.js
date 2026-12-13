import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { createOkxLivePositionCloseSigner } from "../src/okx-live-position-close-signer.js";

const position = Object.freeze({
  instrumentId: "BTC-USDT-SWAP",
  marginMode: "isolated",
  positionSide: "long",
  closeClientOrderId: "closeIntent0001"
});
const body = JSON.stringify({
  instId: position.instrumentId,
  mgnMode: position.marginMode,
  posSide: position.positionSide,
  autoCxl: false,
  clOrdId: position.closeClientOrderId
});
const authority = Object.freeze({});
const now = Date.parse("2026-12-13T00:00:00.000Z");
const config = {
  mode: "live",
  positionCloseWriteEnabled: true,
  apiKey: "live-key",
  secretKey: "live-secret",
  passphrase: "live-pass",
  signingAuthority: authority,
  cryptoProvider: webcrypto,
  clock: () => now
};

test("signs only the canonical full-position close body for the fixed endpoint", async () => {
  const signer = createOkxLivePositionCloseSigner(config);
  const signed = await signer.signPositionClose({
    method: "POST", path: "/api/v5/trade/close-position", body, position, authority
  });
  const expected = createHmac("sha256", config.secretKey)
    .update("2026-12-13T00:00:00.000ZPOST/api/v5/trade/close-position" + body)
    .digest("base64");
  assert.equal(signed.headers["OK-ACCESS-SIGN"], expected);
  assert.equal(signed.headers["OK-ACCESS-TIMESTAMP"], "2026-12-13T00:00:00.000Z");
  assert.equal(signed.mode, "live");
  assert.equal(signed.positionCloseWriteEnabled, true);
  assert.equal(signed.headers["x-simulated-trading"], undefined);
  assert.equal(Object.isFrozen(signed), true);
  assert.equal(Object.isFrozen(signed.headers), true);
});

test("requires the independent position-close gate and complete credentials", () => {
  assert.throws(() => createOkxLivePositionCloseSigner({ ...config, positionCloseWriteEnabled: false }),
    /LIVE_POSITION_CLOSE_WRITES_DISABLED/);
  assert.throws(() => createOkxLivePositionCloseSigner({ ...config, mode: "demo" }), /LIVE_MODE_REQUIRED/);
  assert.throws(() => createOkxLivePositionCloseSigner({ ...config, apiKey: "" }),
    /OKX_LIVE_CREDENTIALS_REQUIRED/);
  assert.throws(() => createOkxLivePositionCloseSigner({ ...config, signingAuthority: null }),
    /LIVE_POSITION_CLOSE_SIGNING_AUTHORITY_REQUIRED/);
});

test("rejects every non-close path, non-POST method and forged authority", async () => {
  const signer = createOkxLivePositionCloseSigner(config);
  await assert.rejects(signer.signPositionClose({
    method: "POST", path: "/api/v5/trade/order", body, position, authority
  }), /OKX_LIVE_POSITION_CLOSE_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signPositionClose({
    method: "GET", path: "/api/v5/trade/close-position", body, position, authority
  }), /OKX_LIVE_POSITION_CLOSE_PATH_NOT_ALLOWED/);
  await assert.rejects(signer.signPositionClose({
    method: "POST", path: "/api/v5/trade/close-position", body, position, authority: {}
  }), /LIVE_POSITION_CLOSE_SIGNING_AUTHORITY_REQUIRED/);
});

test("rejects extra fields, noncanonical JSON and malformed bodies", async () => {
  const signer = createOkxLivePositionCloseSigner(config);
  const invalid = [
    JSON.stringify({ ...JSON.parse(body), sz: "1" }),
    JSON.stringify({ ...JSON.parse(body), reduceOnly: true }),
    JSON.stringify({ ...JSON.parse(body), autoCxl: true }),
    JSON.stringify({ ...JSON.parse(body), mgnMode: "cross" }),
    JSON.stringify({ ...JSON.parse(body), posSide: "net" }),
    JSON.stringify({ ...JSON.parse(body), clOrdId: null }),
    "{",
    "",
    "null"
  ];
  for (const value of invalid) {
    await assert.rejects(signer.signPositionClose({
      method: "POST", path: "/api/v5/trade/close-position", body: value, position, authority
    }));
  }
  // Match the numeric ID in the supplied position so only the string-type
  // guard can reject it; otherwise the position-mismatch check masks the bug.
  await assert.rejects(signer.signPositionClose({
    method: "POST", path: "/api/v5/trade/close-position",
    body: JSON.stringify({ ...JSON.parse(body), clOrdId: 12345 }),
    position: { ...position, closeClientOrderId: 12345 }, authority
  }), /OKX_LIVE_POSITION_CLOSE_BODY_NOT_ALLOWED/);
  await assert.rejects(signer.signPositionClose({
    method: "POST", path: "/api/v5/trade/close-position",
    body: JSON.stringify(JSON.parse(body), null, 2), position, authority
  }), /BODY_NOT_CANONICAL/);
});

test("binds instrument, margin mode, side and client order ID to the verified position", async () => {
  const signer = createOkxLivePositionCloseSigner(config);
  const mismatches = [
    { ...position, instrumentId: "ETH-USDT-SWAP" },
    { ...position, marginMode: "cross" },
    { ...position, positionSide: "short" },
    { ...position, closeClientOrderId: "differentIntent" }
  ];
  for (const snapshot of mismatches) {
    await assert.rejects(signer.signPositionClose({
      method: "POST", path: "/api/v5/trade/close-position", body, position: snapshot, authority
    }), /POSITION_MISMATCH/);
  }
});

test("accepts the allowlisted ETH short position only when all fields match", async () => {
  const signer = createOkxLivePositionCloseSigner(config);
  const shortPosition = Object.freeze({
    instrumentId: "ETH-USDT-SWAP",
    marginMode: "isolated",
    positionSide: "short",
    closeClientOrderId: "closeIntent0002"
  });
  const shortBody = JSON.stringify({
    instId: shortPosition.instrumentId,
    mgnMode: shortPosition.marginMode,
    posSide: shortPosition.positionSide,
    autoCxl: false,
    clOrdId: shortPosition.closeClientOrderId
  });
  const signed = await signer.signPositionClose({
    method: "POST", path: "/api/v5/trade/close-position",
    body: shortBody, position: shortPosition, authority
  });
  assert.equal(signed.body, shortBody);
});

test("rejects an invalid signing clock", async () => {
  const signer = createOkxLivePositionCloseSigner({ ...config, clock: () => Number.NaN });
  await assert.rejects(signer.signPositionClose({
    method: "POST", path: "/api/v5/trade/close-position", body, position, authority
  }), /INVALID_CLOCK/);
});

test("rejects safe integers outside the JavaScript Date range with a stable clock error", async () => {
  for (const invalidClock of [Number.MAX_SAFE_INTEGER, 8_640_000_000_000_001, -1, 0, Infinity]) {
    const signer = createOkxLivePositionCloseSigner({ ...config, clock: () => invalidClock });
    await assert.rejects(signer.signPositionClose({
      method: "POST", path: "/api/v5/trade/close-position", body, position, authority
    }), /INVALID_CLOCK/);
  }
});
