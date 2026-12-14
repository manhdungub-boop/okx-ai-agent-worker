import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createGoogleReviewerOAuthHandler } from "../src/google-reviewer-oauth-handler.js";
import { createGoogleReviewerSessionAuthenticator } from "../src/google-reviewer-session-authenticator.js";
import { resolveLiveOAuthClientEnvNames } from "../src/okx-live-reviewer-oauth-config.js";

const now = 1800000000000;
const liveOrigin = "https://live-preview.example.test";
const env = {
  OKX_LIVE_PREVIEW_ORIGIN: liveOrigin,
  GOOGLE_OAUTH_CLIENT_ID: "demo-preview-client-id.apps.googleusercontent.com",
  GOOGLE_OAUTH_CLIENT_SECRET: "demo-client-secret",
  GOOGLE_LIVE_OAUTH_CLIENT_ID: "live-preview-client-id.apps.googleusercontent.com",
  GOOGLE_LIVE_OAUTH_CLIENT_SECRET: "live-client-secret",
  GOOGLE_REVIEWER_SUBJECTS: "demo-reviewer-subject",
  GOOGLE_LIVE_REVIEWER_SUBJECTS: "reviewer-subject",
  OKX_LIVE_INTERNAL_RPC_SECRET: "INTERNAL_RPC_CAPABILITY_FOR_TESTS_0123456789ABCDEF"
};
const cookies = {
  transaction: "__Host-okx_live_oauth_tx",
  subDiagnostic: "__Host-okx_live_sub_diagnostic_tx",
  session: "__Host-okx_live_reviewer_session",
  csrf: "__Host-okx_live_reviewer_csrf"
};

function makeLedger() {
  const calls = [];
  return {
    calls,
    async admitOAuthStart(input) { calls.push(["admit", input]); return { allowed: true, retryAt: now + 60000 }; },
    async createOAuthTransaction(input) { calls.push(["createTransaction", input]); return { created: true }; },
    async consumeOAuthTransaction(input) { calls.push(["consumeTransaction", input]); return null; },
    async createReviewerSession(input, capability) { calls.push(["createSession", input, capability]); return { created: true }; },
    async resolveReviewerSession(input) { calls.push(["resolveSession", input]); return null; },
    async revokeReviewerSession(input) { calls.push(["revokeSession", input]); return { revoked: true }; },
    async touchReviewerSession(input) { calls.push(["touchSession", input]); return null; }
  };
}

test("Live OAuth selects a complete dedicated client pair or falls back to the shared Preview client", () => {
  assert.deepEqual(resolveLiveOAuthClientEnvNames(env), {
    clientIdEnvName: "GOOGLE_LIVE_OAUTH_CLIENT_ID",
    clientSecretEnvName: "GOOGLE_LIVE_OAUTH_CLIENT_SECRET"
  });
  const { GOOGLE_LIVE_OAUTH_CLIENT_ID: ignoredLiveIdForShared, GOOGLE_LIVE_OAUTH_CLIENT_SECRET: ignoredLiveSecretForShared, ...sharedOnly } = env;
  assert.deepEqual(resolveLiveOAuthClientEnvNames(sharedOnly), {
    clientIdEnvName: "GOOGLE_OAUTH_CLIENT_ID",
    clientSecretEnvName: "GOOGLE_OAUTH_CLIENT_SECRET"
  });
  const { GOOGLE_LIVE_OAUTH_CLIENT_SECRET: ignoredLiveSecretForPartial, ...partialDedicated } = env;
  assert.deepEqual(resolveLiveOAuthClientEnvNames(partialDedicated), {
    clientIdEnvName: "GOOGLE_OAUTH_CLIENT_ID",
    clientSecretEnvName: "GOOGLE_OAUTH_CLIENT_SECRET"
  });
});

test("Live OAuth can use the shared Preview Google client without sharing its transaction cookie", async () => {
  const { GOOGLE_LIVE_OAUTH_CLIENT_ID, GOOGLE_LIVE_OAUTH_CLIENT_SECRET, ...sharedEnv } = env;
  const ledger = makeLedger();
  const handler = createGoogleReviewerOAuthHandler({
    env: sharedEnv, executionLedger: ledger, reviewerSessionIssuerCapability: sharedEnv.OKX_LIVE_INTERNAL_RPC_SECRET, authenticateGoogle: async () => null,
    fetchImpl: async () => { throw new Error("unexpected network"); },
    cryptoProvider: webcrypto, clock: () => now,
    routePrefix: "/auth/google/live", originEnvName: "OKX_LIVE_PREVIEW_ORIGIN",
    logoutPath: "/auth/google/live/logout", diagnosticsEnabled: false, cookieNames: cookies
  });
  const response = await handler(new Request(liveOrigin + "/auth/google/live/start", {
    headers: { "cf-connecting-ip": "203.0.113.21" }
  }));
  assert.equal(response.status, 302);
  const authorization = new URL(response.headers.get("location"));
  assert.equal(authorization.searchParams.get("redirect_uri"), liveOrigin + "/auth/google/live/callback");
  assert.equal(authorization.searchParams.get("client_id"), sharedEnv.GOOGLE_OAUTH_CLIENT_ID);
  assert.match(response.headers.get("set-cookie"), /__Host-okx_live_oauth_tx=/);
  assert.doesNotMatch(response.headers.get("set-cookie"), /__Host-okx_oauth_tx=/);
  assert.equal(ledger.calls.filter(([name]) => name === "createTransaction").length, 1);
});

test("Live OAuth uses its own callback URI, transaction cookie and route prefix", async () => {
  const ledger = makeLedger();
  const handler = createGoogleReviewerOAuthHandler({
    env, executionLedger: ledger, reviewerSessionIssuerCapability: env.OKX_LIVE_INTERNAL_RPC_SECRET, authenticateGoogle: async () => null,
    fetchImpl: async () => { throw new Error("unexpected network"); },
    cryptoProvider: webcrypto, clock: () => now,
    routePrefix: "/auth/google/live", originEnvName: "OKX_LIVE_PREVIEW_ORIGIN",
    clientIdEnvName: "GOOGLE_LIVE_OAUTH_CLIENT_ID", clientSecretEnvName: "GOOGLE_LIVE_OAUTH_CLIENT_SECRET",
    logoutPath: "/auth/google/live/logout", diagnosticsEnabled: false, cookieNames: cookies
  });
  const response = await handler(new Request(liveOrigin + "/auth/google/live/start", {
    headers: { "cf-connecting-ip": "203.0.113.20" }
  }));
  assert.equal(response.status, 302);
  const authorization = new URL(response.headers.get("location"));
  assert.equal(authorization.searchParams.get("redirect_uri"), liveOrigin + "/auth/google/live/callback");
  assert.equal(authorization.searchParams.get("client_id"), env.GOOGLE_LIVE_OAUTH_CLIENT_ID);
  assert.notEqual(authorization.searchParams.get("client_id"), env.GOOGLE_OAUTH_CLIENT_ID);
  assert.match(response.headers.get("set-cookie"), /__Host-okx_live_oauth_tx=/);
  assert.doesNotMatch(response.headers.get("set-cookie"), /__Host-okx_oauth_tx=/);
  assert.equal(ledger.calls.filter(([name]) => name === "createTransaction").length, 1);
  assert.equal(await handler(new Request(liveOrigin + "/auth/google/sub-diagnostic/start")), null);
});

test("successful Live Google OAuth callback supplies the internal issuer capability to the DO", async () => {
  const ledger = makeLedger();
  ledger.consumeOAuthTransaction = async input => {
    ledger.calls.push(["consumeTransaction", input]);
    return {redirectUri: liveOrigin + "/auth/google/live/callback", nonce:"expected-nonce", codeVerifier:"a".repeat(43)};
  };
  const capability = env.OKX_LIVE_INTERNAL_RPC_SECRET;
  const handler = createGoogleReviewerOAuthHandler({
    env, executionLedger: ledger, reviewerSessionIssuerCapability: capability,
    authenticateGoogle: async (request, options) => {
      assert.equal(request.headers.get("authorization"), "Bearer verified-id-token");
      assert.equal(options.expectedNonce, "expected-nonce");
      return {subject:"reviewer-subject", roles:["reviewer"]};
    },
    fetchImpl: async (url, init) => {
      assert.equal(String(url), "https://oauth2.googleapis.com/token");
      assert.equal(init.method, "POST");
      return new Response(JSON.stringify({access_token:"access-token",id_token:"verified-id-token",token_type:"Bearer",expires_in:3600}), {status:200,headers:{"content-type":"application/json"}});
    },
    cryptoProvider:webcrypto, clock:()=>now,
    routePrefix:"/auth/google/live", originEnvName:"OKX_LIVE_PREVIEW_ORIGIN",
    clientIdEnvName:"GOOGLE_LIVE_OAUTH_CLIENT_ID", clientSecretEnvName:"GOOGLE_LIVE_OAUTH_CLIENT_SECRET",
    logoutPath:"/auth/google/live/logout", diagnosticsEnabled:false, cookieNames:cookies
  });
  const start = await handler(new Request(liveOrigin + "/auth/google/live/start", {headers:{"cf-connecting-ip":"203.0.113.31"}}));
  assert.equal(start.status,302);
  const authUrl = new URL(start.headers.get("location"));
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const callback = await handler(new Request(liveOrigin + "/auth/google/live/callback?code=auth-code&state=" + encodeURIComponent(authUrl.searchParams.get("state")), {headers:{cookie,"cf-connecting-ip":"203.0.113.31"}}));
  assert.equal(callback.status,302);
  const created = ledger.calls.find(([name])=>name==="createSession");
  assert.ok(created);
  assert.equal(created[2], capability);
  assert.equal(created[1].subject,"reviewer-subject");
});

test("Live OAuth fails closed when dedicated credentials are missing", async () => {
  const { GOOGLE_LIVE_OAUTH_CLIENT_ID, ...withoutLiveClientId } = env;
  const handler = createGoogleReviewerOAuthHandler({
    env: withoutLiveClientId, executionLedger: makeLedger(), reviewerSessionIssuerCapability: withoutLiveClientId.OKX_LIVE_INTERNAL_RPC_SECRET, authenticateGoogle: async () => null,
    fetchImpl: async () => { throw new Error("unexpected network"); },
    cryptoProvider: webcrypto, clock: () => now,
    routePrefix: "/auth/google/live", originEnvName: "OKX_LIVE_PREVIEW_ORIGIN",
    clientIdEnvName: "GOOGLE_LIVE_OAUTH_CLIENT_ID", clientSecretEnvName: "GOOGLE_LIVE_OAUTH_CLIENT_SECRET",
    logoutPath: "/auth/google/live/logout", diagnosticsEnabled: false, cookieNames: cookies
  });
  const response = await handler(new Request(liveOrigin + "/auth/google/live/start", {
    headers: { "cf-connecting-ip": "203.0.113.20" }
  }));
  assert.equal(response.status, 503);
});

test("Live logout route clears only Live cookies", async () => {
  const handler = createGoogleReviewerOAuthHandler({
    env, executionLedger: makeLedger(), reviewerSessionIssuerCapability: env.OKX_LIVE_INTERNAL_RPC_SECRET, authenticateGoogle: async () => null,
    fetchImpl: async () => { throw new Error("unexpected network"); },
    cryptoProvider: webcrypto, clock: () => now,
    routePrefix: "/auth/google/live", originEnvName: "OKX_LIVE_PREVIEW_ORIGIN",
    logoutPath: "/auth/google/live/logout", diagnosticsEnabled: false, cookieNames: cookies
  });
  const response = await handler(new Request(liveOrigin + "/auth/google/live/logout", {
    method: "POST", headers: { origin: liveOrigin }
  }));
  assert.equal(response.status, 204);
  const setCookie = response.headers.get("set-cookie") || "";
  assert.match(setCookie, /__Host-okx_live_reviewer_session=/);
  assert.match(setCookie, /__Host-okx_live_reviewer_csrf=/);
  assert.doesNotMatch(setCookie, /__Host-okx_reviewer_session=/);
});

test("Live OAuth blocks sign-in without issuer capability but preserves secure logout", async () => {
  const ledger = makeLedger();
  const sessionSecret = "A".repeat(43);
  const csrfDigest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode("okx-google-reviewer-csrf:v1:" + sessionSecret));
  const csrf = [...new Uint8Array(csrfDigest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  const handler = createGoogleReviewerOAuthHandler({
    env, executionLedger: ledger, authenticateGoogle: async () => null,
    routePrefix: "/auth/google/live", originEnvName: "OKX_LIVE_PREVIEW_ORIGIN", cookieNames:cookies,
    logoutPath: "/auth/google/live/logout", cryptoProvider: webcrypto, clock: () => now
  });
  const start = await handler(new Request(liveOrigin + "/auth/google/live/start", {headers:{"cf-connecting-ip":"203.0.113.32"}}));
  assert.equal(start.status,503);
  assert.deepEqual(await start.json(),{error:"LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED"});
  const callback = await handler(new Request(liveOrigin + "/auth/google/live/callback?code=auth-code&state=" + "a".repeat(43), {headers:{
    cookie:cookies.transaction+"="+"b".repeat(43)
  }}));
  assert.equal(callback.status,503);
  assert.deepEqual(await callback.json(),{error:"LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED"});
  assert.deepEqual(ledger.calls,[]);
  const sessionCookie = cookies.session+"="+sessionSecret;
  const csrfCookie = cookies.csrf+"="+csrf;
  const wrongOriginLogout = await handler(new Request(liveOrigin + "/auth/google/live/logout", {method:"POST",headers:{
    origin:"https://attacker.example.test",
    cookie:sessionCookie+"; "+csrfCookie,
    "x-csrf-token":csrf
  }}));
  assert.equal(wrongOriginLogout.status,403);
  const missingCsrfLogout = await handler(new Request(liveOrigin + "/auth/google/live/logout", {method:"POST",headers:{
    origin:liveOrigin,
    cookie:sessionCookie+"; "+csrfCookie
  }}));
  assert.equal(missingCsrfLogout.status,403);
  assert.deepEqual(ledger.calls,[]);
  const logout = await handler(new Request(liveOrigin + "/auth/google/live/logout", {method:"POST",headers:{
    origin:liveOrigin,
    cookie:sessionCookie+"; "+csrfCookie,
    "x-csrf-token":csrf
  }}));
  assert.equal(logout.status,204);
  const sessionDigest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode("okx-google-reviewer-session:v1:" + sessionSecret));
  const sessionHash = [...new Uint8Array(sessionDigest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  assert.deepEqual(ledger.calls.filter(([name])=>name==="revokeSession"), [["revokeSession", {sessionHash, now}]]);
});


test("Live OAuth blocks sign-in and preserves secure logout with malformed issuer capability", async () => {
  const ledger = makeLedger();
  const sessionSecret = "B".repeat(43);
  const csrfDigest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode("okx-google-reviewer-csrf:v1:" + sessionSecret));
  const csrf = [...new Uint8Array(csrfDigest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  const handler = createGoogleReviewerOAuthHandler({
    env, executionLedger: ledger, reviewerSessionIssuerCapability: "malformed-capability",
    authenticateGoogle: async () => null,
    routePrefix: "/auth/google/live", originEnvName: "OKX_LIVE_PREVIEW_ORIGIN", cookieNames:cookies,
    logoutPath: "/auth/google/live/logout", cryptoProvider: webcrypto, clock: () => now
  });
  const start = await handler(new Request(liveOrigin + "/auth/google/live/start", {headers:{"cf-connecting-ip":"203.0.113.33"}}));
  assert.equal(start.status,503);
  assert.deepEqual(await start.json(),{error:"LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED"});
  const callback = await handler(new Request(liveOrigin + "/auth/google/live/callback?code=auth-code&state=" + "c".repeat(43), {headers:{
    cookie:cookies.transaction+"="+"d".repeat(43)
  }}));
  assert.equal(callback.status,503);
  assert.deepEqual(await callback.json(),{error:"LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED"});
  assert.deepEqual(ledger.calls,[]);
  const logout = await handler(new Request(liveOrigin + "/auth/google/live/logout", {method:"POST",headers:{
    origin:liveOrigin,
    cookie:cookies.session+"="+sessionSecret+"; "+cookies.csrf+"="+csrf,
    "x-csrf-token":csrf
  }}));
  assert.equal(logout.status,204);
  assert.equal(ledger.calls.filter(([name])=>name==="revokeSession").length,1);
});

test("Live session authenticator reads only the dedicated Live session cookie", async () => {
  const secret = "s".repeat(43);
  const ledger = {
    async resolveReviewerSession() {
      return { subject: "reviewer-subject", createdAt: now, absoluteExpiresAt: now + 3600000, idleExpiresAt: now + 1800000 };
    },
    async touchReviewerSession() {
      return { subject: "reviewer-subject", createdAt: now, absoluteExpiresAt: now + 3600000, idleExpiresAt: now + 1800000 };
    }
  };
  const auth = createGoogleReviewerSessionAuthenticator({
    executionLedger: ledger, cryptoProvider: webcrypto, clock: () => now,
    cookieName: cookies.session
  });
  const live = await auth(new Request(liveOrigin + "/api/live/account/health", {
    headers: { cookie: cookies.session + "=" + secret }
  }));
  assert.equal(live.subject, "reviewer-subject");
  assert.equal(await auth(new Request(liveOrigin + "/api/live/account/health", {
    headers: { cookie: "__Host-okx_reviewer_session=" + secret }
  })), null);
});
