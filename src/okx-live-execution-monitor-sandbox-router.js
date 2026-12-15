import { createGoogleReviewerOAuthHandler } from "./google-reviewer-oauth-handler.js";
import { createGoogleReviewerAuthenticator } from "./google-reviewer-authenticator.js";
import { createGoogleReviewerSessionAuthenticator } from "./google-reviewer-session-authenticator.js";
import { createOkxLiveReadOnlyAccountHandler } from "./okx-live-readonly-handler.js";

const DISABLED_REVIEWER_SUBJECT = "live-preview-auth-disabled-until-google-sub-is-configured";
const DEFAULT_CLOCK = () => Date.now();
const AUTHENTICATOR_CACHE = new Map();
const LANDING_HEADERS = Object.freeze({
  "cache-control": "no-store",
  "location": "/api/live/account/readonly",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff"
});

export function getCachedGoogleReviewerAuthenticator({ clientId, allowedSubjects, fetchImpl, cryptoProvider, clock }) {
  const key = JSON.stringify([clientId, allowedSubjects]);
  const cached = AUTHENTICATOR_CACHE.get(key);
  if (cached && cached.fetchImpl === fetchImpl && cached.cryptoProvider === cryptoProvider && cached.clock === clock) {
    AUTHENTICATOR_CACHE.delete(key);
    AUTHENTICATOR_CACHE.set(key, cached);
    return cached.authenticator;
  }
  const authenticator = createGoogleReviewerAuthenticator({ clientId, allowedSubjects, fetchImpl, cryptoProvider, clock });
  AUTHENTICATOR_CACHE.delete(key);
  AUTHENTICATOR_CACHE.set(key, { fetchImpl, cryptoProvider, clock, authenticator });
  if (AUTHENTICATOR_CACHE.size > 16) AUTHENTICATOR_CACHE.delete(AUTHENTICATOR_CACHE.keys().next().value);
  return authenticator;
}
const NOT_FOUND_HEADERS = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
});

function parseReviewerSubjects(raw) {
  if (typeof raw !== "string" || raw.length > 30000) return [];
  const values = raw.split(",").map(value => value.trim());
  if (!values.length || values.length > 100 || values.some(value => !/^[A-Za-z0-9_-]{1,256}$/.test(value))) return [];
  if (new Set(values).size !== values.length) return [];
  return values;
}

/** Preview-only router. It exposes Google reviewer auth and GET-only Live account reads. */
export function createOkxLiveExecutionMonitorSandboxRouter({
  env,
  executionLedger,
  fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto,
  clock = DEFAULT_CLOCK,
  signerFactory,
  clientFactory
} = {}) {
  if (!env || !executionLedger) throw new Error("LIVE_REVIEWER_ROUTER_CONFIGURATION_INVALID");

  const configuredSubjects = parseReviewerSubjects(
    env.GOOGLE_LIVE_REVIEWER_SUBJECTS ?? env.GOOGLE_REVIEWER_SUBJECTS
  );
  // An email address is not a Google OIDC sub. Until a valid subject is configured,
  // normal reviewer authentication remains closed while the email-verified diagnostic
  // flow can reveal the stable sub without creating a reviewer session.
  const allowedSubjects = configuredSubjects.length ? configuredSubjects : [DISABLED_REVIEWER_SUBJECT];
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID;
  const authenticateGoogle = typeof clientId === "string" && clientId.trim() === clientId &&
    clientId.length >= 10 && clientId.length <= 512
    ? getCachedGoogleReviewerAuthenticator({ clientId, allowedSubjects, fetchImpl, cryptoProvider, clock })
    : async () => null;

  const authenticateSession = createGoogleReviewerSessionAuthenticator({
    executionLedger, cryptoProvider, clock
  });
  const oauthHandler = createGoogleReviewerOAuthHandler({
    env,
    executionLedger,
    authenticateGoogle,
    fetchImpl,
    cryptoProvider,
    clock,
    originEnvName: "OKX_LIVE_PREVIEW_ORIGIN",
    diagnosticEmailEnvName: "OKX_LIVE_REVIEWER_DIAGNOSTIC_EMAIL",
    diagnosticsEnabled: true
  });

  // Map only the dedicated read-only secret names. No trade-capable credentials
  // are accepted by this account snapshot route.
  const readOnlyEnv = Object.freeze({
    OKX_LIVE_API_KEY: env.OKX_LIVE_READONLY_API_KEY,
    OKX_LIVE_SECRET_KEY: env.OKX_LIVE_READONLY_SECRET_KEY,
    OKX_LIVE_PASSPHRASE: env.OKX_LIVE_READONLY_PASSPHRASE
  });
  const accountReadHandler = createOkxLiveReadOnlyAccountHandler({
    env: readOnlyEnv,
    authenticateRequest: authenticateSession,
    fetchImpl,
    cryptoProvider,
    clock,
    ...(typeof signerFactory === "function" ? { signerFactory } : {}),
    ...(typeof clientFactory === "function" ? { clientFactory } : {})
  });

  return async function routeLivePreviewRequest(request) {
    const oauthResponse = await oauthHandler(request);
    if (oauthResponse) return oauthResponse;
    const url = new URL(request.url);
    if (url.pathname === "/" && request.method === "GET") {
      return new Response(null, { status: 302, headers: LANDING_HEADERS });
    }
    if (url.pathname === "/api/live/account/readonly") return accountReadHandler(request);
    return new Response(JSON.stringify({ error: "NOT_FOUND" }), {
      status: 404,
      headers: NOT_FOUND_HEADERS
    });
  };
}
