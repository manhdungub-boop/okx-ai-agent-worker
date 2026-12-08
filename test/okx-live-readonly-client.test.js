import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveReadOnlyClient } from "../src/okx-live-readonly-client.js";

const signer = {
  mode: "live", readOnly: true,
  signGet: async path => ({ "x-signed-path": path })
};
const jsonResponse = data => new Response(JSON.stringify({ code: "0", data }), {
  status: 200, headers: { "content-type": "application/json" }
});

test("Live client requires explicit read-only Live signer", () => {
  assert.throws(() => createOkxLiveReadOnlyClient({ mode: "demo", readOnly: true, signer }), /LIVE_MODE_REQUIRED/);
  assert.throws(() => createOkxLiveReadOnlyClient({ mode: "live", readOnly: false, signer }), /READ_ONLY_MODE_REQUIRED/);
  assert.throws(() => createOkxLiveReadOnlyClient({ mode: "live", readOnly: true, signer: {} }), /READ_ONLY_MODE_REQUIRED/);
});

test("Live client calls only fixed GET account endpoints", async () => {
  const seen = [];
  const client = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), method: init.method, path: init.headers["x-signed-path"] });
      return jsonResponse([]);
    }
  });
  for (const read of [client.getAccountConfig, client.getBalance, client.getPositions, client.getAccountPositionRisk]) {
    const result = await read();
    assert.equal(result.mode, "live");
    assert.equal(result.readOnly, true);
    assert.equal(result.source, "OKX_LIVE_PRIVATE_READ");
  }
  assert.equal(seen.length, 4);
  assert.ok(seen.every(item => item.method === "GET" && item.url.startsWith("https://openapi.okx.com/api/v5/account/")));
  assert.ok(seen.every(item => item.url.endsWith(item.path)));
});

test("Live client rejects malformed or non-OKX API responses", async () => {
  const client = createOkxLiveReadOnlyClient({
    mode: "live", readOnly: true, signer,
    fetchImpl: async () => new Response(JSON.stringify({ code: "51000", data: [] }), {
      status: 200, headers: { "content-type": "application/json" }
    })
  });
  await assert.rejects(() => client.getBalance(), /OKX_LIVE_API_ERROR/);
});
