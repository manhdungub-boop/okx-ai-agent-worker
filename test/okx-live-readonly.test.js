import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveReadOnlySigner } from "../src/okx-live-readonly-signer.js";
import { createOkxLiveReadOnlyClient } from "../src/okx-live-readonly-client.js";

const credentials = { mode: "live", readOnly: true, apiKey: "key", secretKey: "secret", passphrase: "pass", clock: () => 1800000000000 };

test("Live signer fails closed for non-Live mode and missing credentials", () => {
  assert.throws(() => createOkxLiveReadOnlySigner({ ...credentials, mode: "demo" }), /LIVE_MODE_REQUIRED/);
  assert.throws(() => createOkxLiveReadOnlySigner({ ...credentials, secretKey: "" }), /OKX_LIVE_CREDENTIALS_REQUIRED/);
});

test("Live signer signs only approved GET account paths and never emits Demo header", async () => {
  const signer = createOkxLiveReadOnlySigner(credentials);
  const headers = await signer.signGet("/api/v5/account/balance");
  assert.equal(headers["OK-ACCESS-KEY"], "key");
  assert.equal(headers["x-simulated-trading"], undefined);
  await assert.rejects(() => signer.signGet("/api/v5/trade/order"), /OKX_LIVE_GET_PATH_NOT_ALLOWED/);
});

test("Live client performs only GET and returns tagged read-only account data", async () => {
  const calls = [];
  const signer = { mode: "live", readOnly: true, async signGet(path) { return { path }; } };
  const client = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer, fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ code: "0", data: [{ totalEq: "10" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  const result = await client.getBalance();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(result.mode, "live");
  assert.equal(result.readOnly, true);
  assert.equal(result.data[0].totalEq, "10");
});

test("Live client rejects non-Live signer and exchange API errors", async () => {
  assert.throws(() => createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer: { mode: "demo", readOnly: true, signGet() {} }
  }), /READ_ONLY_MODE_REQUIRED/);
  const signer = { mode: "live", readOnly: true, async signGet() { return {}; } };
  const client = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async () => new Response(JSON.stringify({ code: "500", data: [] }), { status: 200, headers: { "content-type": "application/json" } })
  });
  await assert.rejects(() => client.getBalance(), /OKX_LIVE_API_ERROR/);
});
