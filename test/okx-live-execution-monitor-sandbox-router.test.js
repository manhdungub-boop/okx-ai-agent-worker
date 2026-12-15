import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createOkxLiveExecutionMonitorSandboxRouter, getCachedGoogleReviewerAuthenticator } from "../src/okx-live-execution-monitor-sandbox-router.js";

const now = 1800000000000;
const sessionSecret = "A".repeat(43);
const env = {
  OKX_LIVE_PREVIEW_ORIGIN: "https://live-preview.example.test",
  GOOGLE_OAUTH_CLIENT_ID: "okx-live-preview-client-id.apps.googleusercontent.com",
  GOOGLE_OAUTH_CLIENT_SECRET: "test-client-secret",
  GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject",
  OKX_LIVE_READONLY_API_KEY: "readonly-key",
  OKX_LIVE_READONLY_SECRET_KEY: "readonly-secret",
  OKX_LIVE_READONLY_PASSPHRASE: "readonly-passphrase"
};

function ledgerFixture() {
  return {
    async admitOAuthStart() { return { allowed: true }; },
    async createOAuthTransaction() { return { created: true }; },
    async consumeOAuthTransaction() { return null; },
    async createReviewerSession() { return { created: true }; },
    async resolveReviewerSession({ sessionHash }) {
      return sessionHash === this.expectedSessionHash
        ? { subject: "reviewer-subject", absoluteExpiresAt: now + 3600000, idleExpiresAt: now + 1800000 }
        : null;
    },
    async touchReviewerSession() {
      return { subject: "reviewer-subject", absoluteExpiresAt: now + 3600000, idleExpiresAt: now + 1800000 };
    },
    async revokeReviewerSession() { return { revoked: true }; }
  };
}

async function sessionHash() {
  const digest = await webcrypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("okx-google-reviewer-session:v1:" + sessionSecret)
  );
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

test("Preview router starts Google OAuth with the isolated Live origin", async () => {
  const ledger = ledgerFixture();
  const route = createOkxLiveExecutionMonitorSandboxRouter({ env, executionLedger: ledger, cryptoProvider: webcrypto, clock: () => now });
  const response = await route(new Request(env.OKX_LIVE_PREVIEW_ORIGIN + "/auth/google/start", {
    headers: { "cf-connecting-ip": "203.0.113.10" }
  }));
  assert.equal(response.status, 302);
  const authorization = new URL(response.headers.get("location"));
  assert.equal(authorization.searchParams.get("redirect_uri"), env.OKX_LIVE_PREVIEW_ORIGIN + "/auth/google/callback");
  assert.equal(authorization.searchParams.get("response_type"), "code");
});

test("Live reviewer-subject diagnostics stay disabled unless explicitly enabled", async () => {
  const ledger = ledgerFixture();
  const route = createOkxLiveExecutionMonitorSandboxRouter({
    env: { ...env, GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer@example.com" },
    executionLedger: ledger,
    cryptoProvider: webcrypto,
    clock: () => now
  });
  const response = await route(new Request(env.OKX_LIVE_PREVIEW_ORIGIN + "/auth/google/sub-diagnostic/start", {
    headers: { "cf-connecting-ip": "203.0.113.10" }
  }));
  assert.equal(response.status, 404);
});

test("Live account snapshot is GET-only and requires a reviewer session", async () => {
  const ledger = ledgerFixture();
  ledger.expectedSessionHash = await sessionHash();
  let signerInput;
  const route = createOkxLiveExecutionMonitorSandboxRouter({
    env, executionLedger: ledger, cryptoProvider: webcrypto, clock: () => now,
    signerFactory: input => { signerInput = input; return {}; },
    clientFactory: () => ({
      getAccountConfig: async () => ({ source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true, data: [{ posMode: "long_short_mode", perm: "read_only" }] }),
      getBalance: async () => ({ source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true, data: [{ details: [] }] }),
      getPositions: async () => ({ source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true, data: [] }),
      getAccountPositionRisk: async () => ({ source: "OKX_LIVE_PRIVATE_READ", mode: "live", readOnly: true, data: [{ posData: [] }] })
    })
  });
  const url = env.OKX_LIVE_PREVIEW_ORIGIN + "/api/live/account/readonly";
  const unauthorized = await route(new Request(url));
  assert.equal(unauthorized.status, 401);
  const wrongMethod = await route(new Request(url, { method: "POST" }));
  assert.equal(wrongMethod.status, 405);
  const authorized = await route(new Request(url, {
    headers: { cookie: "__Host-okx_reviewer_session=" + sessionSecret }
  }));
  assert.equal(authorized.status, 200);
  const body = await authorized.json();
  assert.equal(body.readOnly, true);
  assert.equal(body.exchangeOrderWrites, false);
  assert.equal(body.apiKeyPermissions.read, true);
  assert.equal(body.apiKeyPermissions.trade, false);
  assert.equal(signerInput.apiKey, "readonly-key");
  assert.equal(signerInput.secretKey, "readonly-secret");
  assert.equal(signerInput.passphrase, "readonly-passphrase");
});

test("unknown Preview paths remain closed", async () => {
  const route = createOkxLiveExecutionMonitorSandboxRouter({ env, executionLedger: ledgerFixture(), cryptoProvider: webcrypto, clock: () => now });
  const response = await route(new Request(env.OKX_LIVE_PREVIEW_ORIGIN + "/anything"));
  assert.equal(response.status, 404);
});


test("successful Google OAuth landing redirects to the authenticated read-only snapshot", async () => {
  const route = createOkxLiveExecutionMonitorSandboxRouter({
    env, executionLedger: ledgerFixture(), cryptoProvider: webcrypto, clock: () => now
  });
  const response = await route(new Request(env.OKX_LIVE_PREVIEW_ORIGIN + "/"));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/api/live/account/readonly");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
});

test("Google verifier instance is reused across router construction in a warm isolate", () => {
  const fetchImpl = async () => new Response(JSON.stringify({ keys: [] }), {
    status: 200, headers: { "content-type": "application/json" }
  });
  const clock = () => now;
  const options = {
    clientId: "cache-test-client-id.apps.googleusercontent.com",
    allowedSubjects: ["cache-test-reviewer-sub"],
    fetchImpl,
    cryptoProvider: webcrypto,
    clock
  };
  const first = getCachedGoogleReviewerAuthenticator(options);
  const second = getCachedGoogleReviewerAuthenticator(options);
  assert.strictEqual(second, first);
  const differentTransport = getCachedGoogleReviewerAuthenticator({
    ...options,
    fetchImpl: async () => new Response("{}", { status: 200 })
  });
  assert.notStrictEqual(differentTransport, first);
});
