import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createOkxLiveReadOnlySigner } from "../src/okx-live-readonly-signer.js";

const credentials = { apiKey: "test-key", secretKey: "test-secret", passphrase: "test-pass" };

test("Live signer requires explicit live read-only mode", () => {
  assert.throws(() => createOkxLiveReadOnlySigner({ mode: "demo", readOnly: true, ...credentials }), /LIVE_MODE_REQUIRED/);
  assert.throws(() => createOkxLiveReadOnlySigner({ mode: "live", readOnly: false, ...credentials }), /READ_ONLY_MODE_REQUIRED/);
});

test("Live signer marks production mode and signs only its fixed account GET allowlist", async () => {
  const signer = createOkxLiveReadOnlySigner({
    mode: "live", readOnly: true, ...credentials,
    cryptoProvider: webcrypto, clock: () => 1800000000000
  });
  const headers = await signer.signGet("/api/v5/account/balance");
  assert.equal(headers["OK-ACCESS-KEY"], credentials.apiKey);
  assert.equal(headers["OK-ACCESS-PASSPHRASE"], credentials.passphrase);
  assert.equal(headers["OK-ACCESS-TIMESTAMP"], new Date(1800000000000).toISOString());
  assert.equal(headers["x-simulated-trading"], "0");
  assert.match(headers["OK-ACCESS-SIGN"], /^[A-Za-z0-9+/]+=*$/);
  await assert.doesNotReject(() => signer.signGet("/api/v5/account/positions?instType=SWAP"));
  await assert.rejects(() => signer.signGet("/api/v5/trade/order"), /OKX_LIVE_GET_PATH_NOT_ALLOWED/);
  await assert.rejects(() => signer.signGet("/api/v5/account/balance?ccy=USDT"), /OKX_LIVE_GET_PATH_NOT_ALLOWED/);
});
