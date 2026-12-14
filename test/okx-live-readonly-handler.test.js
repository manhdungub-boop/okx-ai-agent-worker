import test from "node:test";
import assert from "node:assert/strict";
import { createOkxLiveReadOnlyAccountHandler, createOkxLiveCredentialEnvironmentDiagnosticHandler } from "../src/okx-live-readonly-handler.js";

const env = {
  OKX_LIVE_READONLY_API_KEY: "readonly-key",
  OKX_LIVE_READONLY_SECRET_KEY: "readonly-secret",
  OKX_LIVE_READONLY_PASSPHRASE: "readonly-pass",
  // Distinct legacy credentials prove the handler never falls back to them.
  OKX_LIVE_API_KEY: "legacy-live-key",
  OKX_LIVE_SECRET_KEY: "legacy-live-secret",
  OKX_LIVE_PASSPHRASE: "legacy-live-pass"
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
        getAccountConfig: async () => tagged([{ posMode: "long_short_mode", perm: "read_only", uid: "123456789012345678" }]),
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
  assert.deepEqual(body.apiKeyPermissions, { verified: true, read: true, trade: false, withdraw: false });
  assert.equal(body.balanceAssetCount, 1);
  assert.equal(body.positionsCount, 1);
  assert.equal(body.riskPositionCount, 1);
  assert.equal(JSON.stringify(body).includes("BTC-USDT-SWAP"), false);
  assert.equal(signerOptions.mode, "live");
  assert.equal(signerOptions.readOnly, true);
  assert.equal(signerOptions.apiKey, "readonly-key");
  assert.equal(signerOptions.secretKey, "readonly-secret");
  assert.equal(signerOptions.passphrase, "readonly-pass");
  assert.equal(clientOptions.mode, "live");
  assert.equal(clientOptions.readOnly, true);
});

test("Live account health fails closed when credentials are missing", async () => {
  const handler = createOkxLiveReadOnlyAccountHandler({
    env: { OKX_LIVE_API_KEY: "legacy-key", OKX_LIVE_SECRET_KEY: "legacy-secret", OKX_LIVE_PASSPHRASE: "legacy-pass" },
    authenticateRequest: async () => reviewer,
    signerFactory: () => { throw new Error("SIGNER_MUST_NOT_BE_CREATED"); }
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.diagnosticCode, "LIVE_CREDENTIALS_MISSING");
});


test("Live account health rejects a dedicated key with Trade permission before reading balances or positions", async () => {
  const calls = [];
  const handler = createOkxLiveReadOnlyAccountHandler({
    env, authenticateRequest: async () => reviewer,
    signerFactory: () => ({ mode: "live", readOnly: true }),
    clientFactory: () => ({
      getAccountConfig: async () => { calls.push("config"); return tagged([{ posMode: "long_short_mode", perm: "read_only,trade" }]); },
      getBalance: async () => { calls.push("balance"); return tagged([{ details: [] }]); },
      getPositions: async () => { calls.push("positions"); return tagged([]); },
      getAccountPositionRisk: async () => { calls.push("risk"); return tagged([{ posData: [] }]); }
    })
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.diagnosticCode, "LIVE_READONLY_KEY_PERMISSION_INVALID");
  assert.deepEqual(calls, ["config"]);
  assert.equal(body.apiKeyPermissions.trade, true);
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
      getAccountConfig: async () => tagged([{ posMode: "long_short_mode", perm: "read_only" }]),
      getBalance: async () => { throw new Error("OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50101"); },
      getPositions: async () => { throw new Error("OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50101"); },
      getAccountPositionRisk: async () => tagged([{ posData: [] }])
    })
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "LIVE_ACCOUNT_READ_UNAVAILABLE");
  assert.equal(body.endpointDiagnostics.BALANCE, "LIVE_READ_BALANCE_OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50101");
  assert.equal(body.endpointDiagnostics.POSITIONS, "LIVE_READ_POSITIONS_OKX_LIVE_HTTP_ERROR_401_UPSTREAM_50101");
  assert.equal(body.endpointDiagnostics.POSITION_RISK, undefined);
  assert.equal(JSON.stringify(body).includes("secret"), false);
});


test("Live credential environment diagnostic performs only reviewer-authenticated account-config GETs", async () => {
  const seen = [];
  const signerOptions = [];
  const handler = createOkxLiveCredentialEnvironmentDiagnosticHandler({
    env: {
      OKX_LIVE_READONLY_API_KEY: "readonly-live-key", OKX_LIVE_READONLY_SECRET_KEY: "readonly-live-secret", OKX_LIVE_READONLY_PASSPHRASE: "readonly-live-pass",
      OKX_LIVE_API_KEY: "legacy-live-key", OKX_LIVE_SECRET_KEY: "legacy-live-secret", OKX_LIVE_PASSPHRASE: "legacy-live-pass",
      OKX_DEMO_API_KEY: "demo-key", OKX_DEMO_SECRET_KEY: "demo-secret", OKX_DEMO_PASSPHRASE: "demo-pass"
    },
    authenticateRequest: async () => reviewer,
    clock: () => 1800000000000,
    signerFactory: options => { signerOptions.push(options); return { mode: "live", readOnly: true, signGet: async () => ({}) }; },
    clientFactory: options => ({
      getAccountConfig: async () => {
        await options.fetchImpl("https://openapi.okx.com/api/v5/account/config", {
          method: "GET", headers: { "x-simulated-trading": "0" }
        });
        return { source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true, data: [{ posMode: "long_short_mode", perm: "read_only" }] };
      }
    }),
    fetchImpl: async (url, init) => {
      const headers = new Headers(init.headers);
      seen.push({ url: String(url), method: init.method, simulatedTrading: headers.get("x-simulated-trading") });
      return new Response(JSON.stringify({ code: "0", data: [{ posMode: "long_short_mode" }] }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
  });
  const response = await handler(new Request("https://preview.invalid/api/live/diagnostics/key-environment"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.status, "DIAGNOSTIC_COMPLETE");
  assert.equal(body.readOnly, true);
  assert.equal(body.exchangeOrderWrites, false);
  assert.equal(body.liveCredentialsPresent, true);
  assert.equal(body.demoCredentialsPresent, true);
  assert.equal(body.liveCredentialsMatchDemo, false);
  assert.deepEqual(Object.values(body.diagnostics), ["OK", "OK", "OK"]);
  assert.deepEqual(seen.map(item => item.simulatedTrading), ["1", "0", "1"]);
  assert.ok(seen.every(item => item.method === "GET" && item.url.endsWith("/api/v5/account/config")));
  assert.ok(signerOptions.every(item => item.mode === "live" && item.readOnly === true));
  assert.deepEqual(signerOptions.slice(1).map(item => [item.apiKey, item.secretKey, item.passphrase]), [
    ["readonly-live-key", "readonly-live-secret", "readonly-live-pass"],
    ["readonly-live-key", "readonly-live-secret", "readonly-live-pass"]
  ]);
  assert.equal(JSON.stringify(body).includes("live-secret"), false);
  assert.equal(JSON.stringify(body).includes("demo-secret"), false);
});

test("Live credential environment diagnostic requires reviewer authentication and GET", async () => {
  const handler = createOkxLiveCredentialEnvironmentDiagnosticHandler({
    env, authenticateRequest: async () => null
  });
  const unauthorized = await handler(new Request("https://preview.invalid/api/live/diagnostics/key-environment"));
  assert.equal(unauthorized.status, 401);
  const methodRejected = await handler(new Request("https://preview.invalid/api/live/diagnostics/key-environment", { method: "POST" }));
  assert.equal(methodRejected.status, 405);
});


test("Live account health never assumes Trade permission when OKX omits or malforms perm", async () => {
  for (const perm of [undefined, "read_only,unknown", "read_only,trade,trade", "read_only,"]) {
    const config = { posMode: "long_short_mode" };
    if (perm !== undefined) config.perm = perm;
    const handler = createOkxLiveReadOnlyAccountHandler({
      env, authenticateRequest: async () => reviewer,
      signerFactory: () => ({ mode: "live", readOnly: true }),
      clientFactory: () => ({
        getAccountConfig: async () => tagged([config]),
        getBalance: async () => tagged([{ details: [] }]),
        getPositions: async () => tagged([]),
        getAccountPositionRisk: async () => tagged([{ posData: [] }])
      })
    });
    const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.diagnosticCode, "LIVE_READONLY_KEY_PERMISSION_INVALID");
    assert.deepEqual(body.apiKeyPermissions, { verified: false, read: false, trade: false, withdraw: false });
  }
});


test("Live credential diagnostic rejects Trade-enabled Live keys while retaining GET-only probes", async () => {
  let call = 0;
  const handler = createOkxLiveCredentialEnvironmentDiagnosticHandler({
    env: {
      OKX_LIVE_READONLY_API_KEY: "readonly-live-key", OKX_LIVE_READONLY_SECRET_KEY: "readonly-live-secret", OKX_LIVE_READONLY_PASSPHRASE: "readonly-live-pass",
      OKX_DEMO_API_KEY: "demo-key", OKX_DEMO_SECRET_KEY: "demo-secret", OKX_DEMO_PASSPHRASE: "demo-pass"
    },
    authenticateRequest: async () => reviewer,
    signerFactory: () => ({ mode: "live", readOnly: true }),
    clientFactory: () => ({
      getAccountConfig: async () => {
        const index = call++;
        return tagged([{ posMode: "long_short_mode", perm: index === 0 ? "read_only" : "read_only,trade" }]);
      }
    }),
    fetchImpl: async () => new Response(JSON.stringify({ code: "0", data: [] }), { status: 200 })
  });
  const response = await handler(new Request("https://preview.invalid/api/live/diagnostics/key-environment"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.diagnostics.DEMO_KEY_WITH_DEMO_HEADER, "OK");
  assert.equal(body.diagnostics.LIVE_KEY_WITH_LIVE_HEADER, "LIVE_API_KEY_PERMISSION_NOT_READ_ONLY");
  assert.equal(body.diagnostics.LIVE_KEY_WITH_DEMO_HEADER, "LIVE_API_KEY_PERMISSION_NOT_READ_ONLY");
  assert.equal(call, 3);
});

test("Live account health preserves the account-config endpoint diagnostic on timeout", async () => {
  const handler = createOkxLiveReadOnlyAccountHandler({
    env, authenticateRequest: async () => reviewer,
    signerFactory: () => ({ mode: "live", readOnly: true }),
    clientFactory: () => ({ getAccountConfig: async () => { throw new Error("OKX_REQUEST_TIMEOUT"); } })
  });
  const response = await handler(new Request("https://preview.invalid/api/live/account/health"));
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.endpointDiagnostics.ACCOUNT_CONFIG, "LIVE_READ_ACCOUNT_CONFIG_OKX_REQUEST_TIMEOUT");
  assert.equal(body.diagnosticCode, "LIVE_READ_ACCOUNT_CONFIG_OKX_REQUEST_TIMEOUT");
});
