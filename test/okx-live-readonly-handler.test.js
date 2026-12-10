import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveReadOnlyAccountHandler } from "../src/okx-live-readonly-handler.js";

const env = {
  OKX_LIVE_API_KEY: "key",
  OKX_LIVE_SECRET_KEY: "secret",
  OKX_LIVE_PASSPHRASE: "pass"
};
const reviewer = { subject: "reviewer", roles: ["reviewer"] };
const tagged = data => ({
  source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true, data
});

test("Live account health requires reviewer authentication", async () => {
  let signerCalls = 0;
  const handler = createOkxLiveReadOnlyAccountHandler({
    env,
    authenticateRequest: async () => null,
    signerFactory: () => { signerCalls += 1; }
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
  assert.equal(response.status, 401);
  assert.equal(signerCalls, 0);
});

test("Live account health returns a minimal read-only snapshot", async () => {
  let signerOptions;
  let clientOptions;
  const handler = createOkxLiveReadOnlyAccountHandler({
    env,
    authenticateRequest: async () => reviewer,
    clock: () => 1800000000000,
    signerFactory: options => {
      signerOptions = options;
      return { mode: "live", readOnly: true };
    },
    clientFactory: options => {
      clientOptions = options;
      return {
        getAccountConfig: async () => tagged([{ posMode: "long_short_mode" }]),
        getBalance: async () => tagged([{ details: [{ ccy: "USDT", eq: "100" }] }]),
        getPositions: async () => tagged([{ instId: "BTC-USDT-SWAP" }]),
        getAccountPositionRisk: async () => tagged([{ posData: [{ instId: "BTC-USDT-SWAP" }] }])
      };
    }
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.mode, "live");
  assert.equal(body.readOnly, true);
  assert.equal(body.exchangeOrderWrites, false);
  assert.equal(body.balanceAssetCount, 1);
  assert.equal(body.positionsCount, 1);
  assert.equal(body.riskPositionCount, 1);
  assert.equal(JSON.stringify(body).includes("BTC-USDT-SWAP"), false);
  assert.equal(signerOptions.mode, "live");
  assert.equal(signerOptions.readOnly, true);
  assert.equal(clientOptions.mode, "live");
  assert.equal(clientOptions.readOnly, true);
});

test("Live account health fails closed when credentials are missing", async () => {
  const handler = createOkxLiveReadOnlyAccountHandler({
    env: { OKX_LIVE_API_KEY: "key" },
    authenticateRequest: async () => reviewer
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
  assert.equal(response.status, 503);
});

test("Live account health rejects non-GET methods", async () => {
  const handler = createOkxLiveReadOnlyAccountHandler({
    env, authenticateRequest: async () => reviewer
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health", {
    method: "POST"
  }));
  assert.equal(response.status, 405);
});

test("Live account health reports sanitized failures independently for all endpoints", async () => {
  const handler = createOkxLiveReadOnlyAccountHandler({
    env,
    authenticateRequest: async () => reviewer,
    signerFactory: () => ({ mode: "live", readOnly: true }),
    clientFactory: () => ({
      getAccountConfig: async () => tagged([{ posMode: "long_short_mode" }]),
      getBalance: async () => { throw new Error("OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50101"); },
      getPositions: async () => { throw new Error("OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50101"); },
      getAccountPositionRisk: async () => tagged([{ posData: [] }])
    })
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "LIVE_ACCOUNT_READ_UNAVAILABLE");
  assert.equal(body.endpointDiagnostics.ACCOUNT_CONFIG, undefined);
  assert.equal(body.endpointDiagnostics.BALANCE, "LIVE_READ_BALANCE_OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50101");
  assert.equal(body.endpointDiagnostics.POSITIONS, "LIVE_READ_POSITIONS_OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50101");
  assert.equal(body.endpointDiagnostics.POSITION_RISK, undefined);
  assert.equal(JSON.stringify(body).includes("secret"), false);
});
