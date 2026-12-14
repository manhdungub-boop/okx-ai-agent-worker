import { isValidOkxLiveInternalRpcCapability } from "./okx-live-internal-rpc-capability.js";
const __name = (fn) => fn;
import { createPkceTransaction, exchangeGoogleAuthorizationCode, probeGoogleTokenEndpoint } from "./google-reviewer-oauth-pkce.js";
var DEFAULT_TX_COOKIE = "__Host-okx_oauth_tx";
var DEFAULT_SUB_DIAGNOSTIC_COOKIE = "__Host-okx_sub_diagnostic_tx";
var DEFAULT_SESSION_COOKIE = "__Host-okx_reviewer_session";
var DEFAULT_CSRF_COOKIE = "__Host-okx_reviewer_csrf";
var AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
var SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1e3;
var SESSION_IDLE_MS = 30 * 60 * 1e3;
var TRANSACTION_TTL_MS = 5 * 60 * 1e3;
var RESPONSE_HEADERS = Object.freeze({
  "cache-control": "no-store, max-age=0",
  "pragma": "no-cache",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
});
function fail18(code) {
  throw new Error(code);
}
__name(fail18, "fail");
function base64Url(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index], hasB = index + 1 < bytes.length, hasC = index + 2 < bytes.length;
    const b = hasB ? bytes[index + 1] : 0, c = hasC ? bytes[index + 2] : 0;
    output += alphabet[a >> 2] + alphabet[(a & 3) << 4 | b >> 4];
    if (hasB) output += alphabet[(b & 15) << 2 | c >> 6];
    if (hasC) output += alphabet[c & 63];
  }
  return output;
}
__name(base64Url, "base64Url");
function randomSecret(cryptoProvider) {
  if (!cryptoProvider || typeof cryptoProvider.getRandomValues !== "function") fail18("CRYPTO_UNAVAILABLE");
  try {
    return base64Url(cryptoProvider.getRandomValues(new Uint8Array(32)));
  } catch {
    fail18("CRYPTO_UNAVAILABLE");
  }
}
__name(randomSecret, "randomSecret");
async function hashHex(cryptoProvider, purpose, value) {
  if (!cryptoProvider?.subtle || typeof cryptoProvider.subtle.digest !== "function" || typeof purpose !== "string" || typeof value !== "string") fail18("CRYPTO_UNAVAILABLE");
  try {
    const bytes = new Uint8Array(await cryptoProvider.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(purpose + ":v1:" + value)
    ));
    return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    fail18("CRYPTO_UNAVAILABLE");
  }
}
__name(hashHex, "hashHex");
function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  if (header.length > 8192) return null;
  const matches = header.split(";").map((part) => part.trim()).filter((part) => part.startsWith(name + "="));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}
__name(readCookie, "readCookie");
function sameSecret2(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}
__name(sameSecret2, "sameSecret");
function clearCookie(name, sameSite, httpOnly = true) {
  return name + "=; Path=/; Max-Age=0; Secure" + (httpOnly ? "; HttpOnly" : "") + (sameSite ? "; SameSite=" + sameSite : "");
}
__name(clearCookie, "clearCookie");
function json2(status, error, extraHeaders = {}, cookies = []) {
  const headers = new Headers({ ...RESPONSE_HEADERS, "content-type": "application/json; charset=utf-8", ...extraHeaders });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify({ error }), { status, headers });
}
__name(json2, "json");
function redirect(location, cookies = []) {
  const headers = new Headers({ ...RESPONSE_HEADERS, location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}
__name(redirect, "redirect");
function empty(status, cookies = []) {
  const headers = new Headers(RESPONSE_HEADERS);
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status, headers });
}
__name(empty, "empty");
function configuredOrigin(value) {
  if (typeof value !== "string" || value.length > 512) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}
__name(configuredOrigin, "configuredOrigin");
function originAllowed(request, origin) {
  const url = new URL(request.url);
  const suppliedOrigin = request.headers.get("origin");
  return url.origin === origin && (suppliedOrigin === null || suppliedOrigin === origin);
}
__name(originAllowed, "originAllowed");
function validClientId(value) {
  return typeof value === "string" && value.trim() === value && value.length >= 10 && value.length <= 512;
}
__name(validClientId, "validClientId");
async function admissionBucket(request, cryptoProvider, clientSecret) {
  const address = request.headers.get("cf-connecting-ip");
  if (typeof address !== "string" || !address || address.length > 128 || /[\\r\\n]/.test(address)) return null;
  try {
    const key = await cryptoProvider.subtle.importKey(
      "raw",
      new TextEncoder().encode(clientSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const digest = new Uint8Array(await cryptoProvider.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode("okx-google-oauth-admission:v1:" + address)
    ));
    return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}
__name(admissionBucket, "admissionBucket");
function createGoogleReviewerOAuthHandler({
  env,
  reviewerSessionIssuerCapability,
  executionLedger,
  authenticateGoogle,
  fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto,
  clock = /* @__PURE__ */ __name(() => Date.now(), "clock"),
  cookieNames = {},
  routePrefix = "/auth/google",
  originEnvName = "OKX_DEMO_PREVIEW_ORIGIN",
  clientIdEnvName = "GOOGLE_OAUTH_CLIENT_ID",
  clientSecretEnvName = "GOOGLE_OAUTH_CLIENT_SECRET",
  logoutPath = "/auth/logout",
  diagnosticsEnabled = true
} = {}) {
  const TX_COOKIE = cookieNames.transaction || DEFAULT_TX_COOKIE;
  const SUB_DIAGNOSTIC_COOKIE = cookieNames.subDiagnostic || DEFAULT_SUB_DIAGNOSTIC_COOKIE;
  const SESSION_COOKIE = cookieNames.session || DEFAULT_SESSION_COOKIE;
  const CSRF_COOKIE = cookieNames.csrf || DEFAULT_CSRF_COOKIE;
  const liveIssuerCapabilityValid = routePrefix !== "/auth/google/live" || isValidOkxLiveInternalRpcCapability(reviewerSessionIssuerCapability);
  if (typeof routePrefix !== "string" || !/^\/auth\/google(?:\/[a-z0-9-]+)?$/.test(routePrefix) ||
      typeof originEnvName !== "string" || !/^[A-Z0-9_]{1,64}$/.test(originEnvName) ||
      typeof clientIdEnvName !== "string" || !/^[A-Z0-9_]{1,64}$/.test(clientIdEnvName) ||
      typeof clientSecretEnvName !== "string" || !/^[A-Z0-9_]{1,64}$/.test(clientSecretEnvName) ||
      typeof logoutPath !== "string" || !/^\/auth\/[a-z0-9/-]+$/.test(logoutPath)) fail18("GOOGLE_REVIEWER_OAUTH_CONFIGURATION_INVALID");
  const origin = configuredOrigin(env?.[originEnvName]);
  const clientId = env?.[clientIdEnvName];
  const clientSecret = env?.[clientSecretEnvName];
  if (!executionLedger || ![
    "createOAuthTransaction",
    "consumeOAuthTransaction",
    "createReviewerSession",
    "resolveReviewerSession",
    "revokeReviewerSession",
    "admitOAuthStart"
  ].every((key) => typeof executionLedger[key] === "function") || typeof authenticateGoogle !== "function" || typeof fetchImpl !== "function" || !cryptoProvider?.subtle || typeof clock !== "function") {
    fail18("GOOGLE_REVIEWER_OAUTH_CONFIGURATION_INVALID");
  }
  const callbackUri = origin ? origin + routePrefix + "/callback" : null;
  async function start(request, { subDiagnostic = false } = {}) {
    const diagnosticEmail = env?.OKX_DEMO_ACCESS_REVIEWER_EMAIL;
    const diagnosticEmailValid = typeof diagnosticEmail === "string" && diagnosticEmail.trim() === diagnosticEmail && diagnosticEmail.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(diagnosticEmail);
    if (subDiagnostic && (env?.GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED !== "true" || !diagnosticEmailValid)) {
      return json2(404, "NOT_FOUND");
    }
    if (!origin || !validClientId(clientId) || typeof clientSecret !== "string" || !clientSecret || clientSecret.length > 1024) return json2(503, "OAUTH_UNAVAILABLE");
    if (!originAllowed(request, origin)) return json2(403, "OAUTH_ORIGIN_INVALID");
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) return json2(503, "OAUTH_UNAVAILABLE");
    try {
      const bucket = await admissionBucket(request, cryptoProvider, clientSecret);
      if (!bucket) return json2(503, "OAUTH_UNAVAILABLE");
      const admission = await executionLedger.admitOAuthStart({ now, bucket });
      if (!admission?.allowed) {
        const retryAfter = Number.isSafeInteger(admission?.retryAt) ? Math.max(1, Math.ceil((admission.retryAt - now) / 1e3)) : 600;
        return json2(429, "OAUTH_RATE_LIMITED", { "retry-after": String(retryAfter) });
      }
      const pkce = await createPkceTransaction({ cryptoProvider });
      const transactionCookie = randomSecret(cryptoProvider);
      const stateHash = await hashHex(cryptoProvider, "okx-google-oauth-state", pkce.state);
      const cookieHash = await hashHex(cryptoProvider, "okx-google-oauth-cookie", transactionCookie);
      await executionLedger.createOAuthTransaction({
        stateHash,
        cookieHash,
        nonce: pkce.nonce,
        codeVerifier: pkce.verifier,
        redirectUri: callbackUri,
        now,
        expiresAt: now + TRANSACTION_TTL_MS
      });
      const authorizationUrl = new URL(AUTHORIZATION_ENDPOINT);
      authorizationUrl.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: callbackUri,
        response_type: "code",
        scope: "openid email",
        state: pkce.state,
        nonce: pkce.nonce,
        code_challenge: pkce.challenge,
        code_challenge_method: "S256",
        prompt: "select_account"
      }).toString();
      const transactionCookieName = subDiagnostic ? SUB_DIAGNOSTIC_COOKIE : TX_COOKIE;
      return redirect(authorizationUrl.toString(), [
        transactionCookieName + "=" + transactionCookie + "; Path=/; Max-Age=300; Secure; HttpOnly; SameSite=Lax"
      ]);
    } catch {
      return json2(503, "OAUTH_UNAVAILABLE");
    }
  }
  __name(start, "start");
  function safeJwksFetchFailureCode(error) {
    const candidates = [error, error?.cause, error?.cause?.cause].filter(Boolean);
    for (const candidate of candidates) {
      const code = typeof candidate?.code === "string" ? candidate.code.toUpperCase() : "";
      if (["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL"].includes(code)) return "dns_error";
      if (["ECONNRESET", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"].includes(code)) return "connection_error";
      if (["ETIMEDOUT", "ESOCKETTIMEDOUT"].includes(code)) return "timeout";
      if (["CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID"].includes(code)) return "tls_error";
    }
    const message = [error?.message, error?.cause?.message].filter((value) => typeof value === "string").join(" ").toLowerCase();
    if (/redirect/.test(message)) return "redirect_error";
    if (/timed? ?out|timeout|deadline/.test(message)) return "timeout";
    if (/dns|enotfound|eai_again|name resolution/.test(message)) return "dns_error";
    if (/tls|certificate|ssl|handshake/.test(message)) return "tls_error";
    if (/connect|socket|reset|refused|unreachable/.test(message)) return "connection_error";
    if (error?.name === "TypeError") return "type_error";
    return "fetch_error";
  }
  __name(safeJwksFetchFailureCode, "safeJwksFetchFailureCode");
  async function jwksConnectivity(request) {
    if (env?.GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED !== "true") return json2(404, "NOT_FOUND");
    if (!origin || !originAllowed(request, origin) || request.body !== null) return json2(403, "OAUTH_ORIGIN_INVALID");
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) return json2(503, "OAUTH_UNAVAILABLE");
    try {
      const sourceBucket = await admissionBucket(request, cryptoProvider, clientSecret);
      if (!sourceBucket) return json2(503, "OAUTH_UNAVAILABLE");
      const bucket = await hashHex(cryptoProvider, "okx-google-jwks-probe", sourceBucket);
      const admission = await executionLedger.admitOAuthStart({ now, bucket });
      if (!admission?.allowed) return json2(429, "OAUTH_RATE_LIMITED", { "retry-after": String(Math.max(1, Math.ceil(((admission.retryAt || now + 6e4) - now) / 1e3))) });
      let response;
      try {
        response = await fetchImpl(GOOGLE_OIDC_JWKS_URI, {
          method: "GET",
          redirect: "manual",
          headers: { accept: "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ reachable: false, code: "network_error", reason: safeJwksFetchFailureCode(error) }), {
          status: 200,
          headers: new Headers({ ...RESPONSE_HEADERS, "content-type": "application/json; charset=utf-8" })
        });
      }
      if ([301, 302, 303, 307, 308].includes(response?.status)) {
        let redirectHost = null;
        let redirectPath = null;
        try {
          const target = new URL(response.headers?.get?.("location") || "", GOOGLE_OIDC_JWKS_URI);
          redirectHost = target.hostname;
          redirectPath = target.pathname;
        } catch {
        }
        return new Response(JSON.stringify({
          reachable: false,
          code: "redirect_observed",
          status: response.status,
          redirectHost,
          redirectPath
        }), { status: 200, headers: new Headers({ ...RESPONSE_HEADERS, "content-type": "application/json; charset=utf-8" }) });
      }
      const contentType = response?.headers?.get?.("content-type") || "";
      const metadata = {
        reachable: Boolean(response && response.status >= 200 && response.status < 300),
        status: Number.isInteger(response?.status) ? response.status : null,
        contentType: contentType.slice(0, 100),
        cfCacheStatus: response?.headers?.get?.("cf-cache-status") || null,
        age: response?.headers?.get?.("age") || null
      };
      if (!response || response.status !== 200 || response.ok !== true) {
        return new Response(JSON.stringify(metadata), { status: 200, headers: new Headers({ ...RESPONSE_HEADERS, "content-type": "application/json; charset=utf-8" }) });
      }
      let bytes;
      try {
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch {
        metadata.bodyReadable = false;
        return new Response(JSON.stringify(metadata), { status: 200, headers: new Headers({ ...RESPONSE_HEADERS, "content-type": "application/json; charset=utf-8" }) });
      }
      metadata.bodyReadable = true;
      metadata.bodyBytes = bytes.byteLength;
      if (!bytes.length || bytes.byteLength > 65536) metadata.jsonShapeValid = false;
      else {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(bytes));
          metadata.jsonShapeValid = Boolean(parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray(parsed.keys) && parsed.keys.length > 0);
          metadata.keyCount = metadata.jsonShapeValid ? parsed.keys.length : 0;
        } catch {
          metadata.jsonShapeValid = false;
        }
      }
      return new Response(JSON.stringify(metadata), { status: 200, headers: new Headers({ ...RESPONSE_HEADERS, "content-type": "application/json; charset=utf-8" }) });
    } catch {
      return json2(503, "OAUTH_CONNECTIVITY_DIAGNOSTIC_UNAVAILABLE");
    }
  }
  __name(jwksConnectivity, "jwksConnectivity");
  async function connectivity(request) {
    if (env?.GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED !== "true") return json2(404, "NOT_FOUND");
    if (!origin || !originAllowed(request, origin) || request.body !== null) return json2(403, "OAUTH_ORIGIN_INVALID");
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) return json2(503, "OAUTH_UNAVAILABLE");
    try {
      const sourceBucket = await admissionBucket(request, cryptoProvider, clientSecret);
      if (!sourceBucket) return json2(503, "OAUTH_UNAVAILABLE");
      const bucket = await hashHex(cryptoProvider, "okx-google-connectivity-probe", sourceBucket);
      const admission = await executionLedger.admitOAuthStart({ now, bucket });
      if (!admission?.allowed) return json2(429, "OAUTH_RATE_LIMITED", { "retry-after": String(Math.max(1, Math.ceil(((admission.retryAt || now + 6e4) - now) / 1e3))) });
      const result = await probeGoogleTokenEndpoint({ fetchImpl, timeoutMs: 5e3 });
      const headers = new Headers({ ...RESPONSE_HEADERS, "content-type": "application/json; charset=utf-8" });
      return new Response(JSON.stringify(result), { status: 200, headers });
    } catch {
      return json2(503, "OAUTH_CONNECTIVITY_DIAGNOSTIC_UNAVAILABLE");
    }
  }
  __name(connectivity, "connectivity");
  async function callback(request) {
    let failureStage = "transaction_validation";
    let diagnosticFlow = false;
    if (!origin || !validClientId(clientId) || typeof clientSecret !== "string" || !clientSecret || clientSecret.length > 1024) return json2(503, "OAUTH_UNAVAILABLE");
    if (!originAllowed(request, origin)) return json2(403, "OAUTH_ORIGIN_INVALID");
    const url = new URL(request.url);
    const codes = url.searchParams.getAll("code");
    const states = url.searchParams.getAll("state");
    if (codes.length !== 1 || states.length !== 1 || !codes[0] || codes[0].length > 4096 || !/^[A-Za-z0-9_-]{43}$/.test(states[0])) {
      return json2(400, "OAUTH_CALLBACK_INVALID");
    }
    const normalTransactionCookie = readCookie(request, TX_COOKIE);
    const diagnosticTransactionCookie = readCookie(request, SUB_DIAGNOSTIC_COOKIE);
    if (Boolean(normalTransactionCookie) === Boolean(diagnosticTransactionCookie)) {
      return json2(400, "OAUTH_TRANSACTION_REQUIRED");
    }
    const subDiagnostic = Boolean(diagnosticTransactionCookie);
    diagnosticFlow = subDiagnostic;
    const transactionCookie = subDiagnostic ? diagnosticTransactionCookie : normalTransactionCookie;
    const transactionCookieName = subDiagnostic ? SUB_DIAGNOSTIC_COOKIE : TX_COOKIE;
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) return json2(503, "OAUTH_UNAVAILABLE");
    try {
      const stateHash = await hashHex(cryptoProvider, "okx-google-oauth-state", states[0]);
      const cookieHash = await hashHex(cryptoProvider, "okx-google-oauth-cookie", transactionCookie);
      const transaction = await executionLedger.consumeOAuthTransaction({ stateHash, cookieHash, now });
      if (!transaction || transaction.redirectUri !== callbackUri || typeof transaction.nonce !== "string" || typeof transaction.codeVerifier !== "string") {
        return json2(400, "OAUTH_TRANSACTION_INVALID");
      }
      if (subDiagnostic && env?.GOOGLE_REVIEWER_SUB_DIAGNOSTIC_ENABLED !== "true") {
        return json2(404, "NOT_FOUND", {}, [clearCookie(transactionCookieName, "Lax")]);
      }
      failureStage = "google_token_exchange";
      const tokenResponse = await exchangeGoogleAuthorizationCode({
        code: codes[0],
        verifier: transaction.codeVerifier,
        redirectUri: callbackUri,
        clientId,
        clientSecret,
        fetchImpl
      });
      failureStage = "google_id_token_verification";
      const idTokenRequest = new Request("https://internal.invalid/google-reviewer-callback", {
        headers: { authorization: "Bearer " + tokenResponse.id_token }
      });
      const principal = await authenticateGoogle(idTokenRequest, {
        expectedNonce: transaction.nonce,
        ...subDiagnostic ? { diagnosticEmail: env?.OKX_DEMO_ACCESS_REVIEWER_EMAIL } : {}
      });
      if (subDiagnostic) {
        failureStage = "diagnostic_identity_validation";
        if (!principal || principal.diagnostic !== true || typeof principal.subject !== "string" || !principal.subject.trim() || !Array.isArray(principal.roles) || principal.roles.length !== 0) {
          return json2(401, "GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED", {}, [clearCookie(transactionCookieName, "Lax")]);
        }
        const headers = new Headers(RESPONSE_HEADERS);
        headers.set("content-type", "application/json; charset=utf-8");
        headers.append("set-cookie", clearCookie(transactionCookieName, "Lax"));
        return new Response(JSON.stringify({ sub: principal.subject }), { status: 200, headers });
      }
      if (!principal || typeof principal.subject !== "string" || !principal.subject.trim() || !Array.isArray(principal.roles) || !principal.roles.includes("reviewer")) {
        return json2(401, "GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED", {}, [clearCookie(transactionCookieName, "Lax")]);
      }
      const sessionSecret = randomSecret(cryptoProvider);
      const sessionHash = await hashHex(cryptoProvider, "okx-google-reviewer-session", sessionSecret);
      const csrfToken = await hashHex(cryptoProvider, "okx-google-reviewer-csrf", sessionSecret);
      const absoluteExpiresAt = now + SESSION_ABSOLUTE_MS;
      const idleExpiresAt = now + SESSION_IDLE_MS;
      await executionLedger.createReviewerSession({
        sessionHash,
        subject: principal.subject,
        createdAt: now,
        now,
        absoluteExpiresAt,
        idleExpiresAt
      }, routePrefix === "/auth/google/live" ? reviewerSessionIssuerCapability : undefined);
      return redirect(origin + "/", [
        SESSION_COOKIE + "=" + sessionSecret + "; Path=/; Max-Age=43200; Secure; HttpOnly; SameSite=Lax",
        CSRF_COOKIE + "=" + csrfToken + "; Path=/; Max-Age=43200; Secure; SameSite=Strict",
        clearCookie(transactionCookieName, "Lax")
      ]);
    } catch (error) {
      const safeGoogleError = typeof error?.message === "string" && error.message.match(/^GOOGLE_TOKEN_EXCHANGE_(INVALID_GRANT|INVALID_CLIENT|UNAUTHORIZED_CLIENT|REDIRECT_URI_MISMATCH|ACCESS_DENIED|INVALID_REQUEST|UNSUPPORTED_GRANT_TYPE)$/);
      const safeDiagnosticCode = typeof error?.diagnosticCode === "string" && /^(?:provider_(?:invalid_grant|invalid_client|unauthorized_client|redirect_uri_mismatch|access_denied|invalid_request|unsupported_grant_type)|network_(?:error|type_error|cause_error|fetch_failed|invalid_url|redirect_policy_error|cache_policy_error|request_init_error|econnreset|econnrefused|enotfound|eai_again|etimedout|connect_timeout|headers_timeout|socket_error|tls_certificate_error|tls_protocol_error)|timeout|http_status_[1-5][0-9]{2}|invalid_content_type|invalid_success_response|response_read_error)$/.test(error.diagnosticCode) ? error.diagnosticCode : null;
      if (diagnosticFlow && safeDiagnosticCode) {
        failureStage = "google_token_exchange:" + safeDiagnosticCode;
      } else if (diagnosticFlow && safeGoogleError) {
        failureStage = "google_token_exchange:" + safeGoogleError[1].toLowerCase();
      }
      const safeVerifierCode = typeof error?.message === "string" && /^(?:GOOGLE_JWKS_UNAVAILABLE|GOOGLE_JWKS_CONTENT_TYPE_INVALID|GOOGLE_JWKS_SIZE_INVALID|GOOGLE_JWKS_INVALID|INVALID_GOOGLE_OIDC_CLOCK|GOOGLE_REVIEWER_CONFIGURATION_INVALID)$/.test(error.message) ? error.message : null;
      if (diagnosticFlow && safeVerifierCode) {
        failureStage = "google_id_token_verification:" + safeVerifierCode.toLowerCase();
      }
      const cookies = [clearCookie(transactionCookieName, "Lax")];
      if (diagnosticFlow) {
        const headers = new Headers({
          ...RESPONSE_HEADERS,
          "content-type": "application/json; charset=utf-8"
        });
        for (const cookie of cookies) headers.append("set-cookie", cookie);
        return new Response(JSON.stringify({
          error: "GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED",
          stage: failureStage
        }), { status: 401, headers });
      }
      return json2(401, "GOOGLE_REVIEWER_AUTHENTICATION_REQUIRED", {}, cookies);
    }
  }
  __name(callback, "callback");
  async function logout(request) {
    if (!origin) return json2(503, "OAUTH_UNAVAILABLE");
    if (request.headers.get("origin") !== origin || !originAllowed(request, origin)) {
      return json2(403, "SAME_ORIGIN_REQUIRED");
    }
    if (new URL(request.url).search || new URL(request.url).hash) return json2(400, "LOGOUT_REQUEST_INVALID");
    if (request.body !== null) return json2(400, "LOGOUT_BODY_INVALID");
    const sessionSecret = readCookie(request, SESSION_COOKIE);
    if (!sessionSecret) {
      return empty(204, [clearCookie(SESSION_COOKIE, "Lax"), clearCookie(CSRF_COOKIE, "Strict", false)]);
    }
    const cookieHeader = request.headers.get("cookie") || "";
    const csrfMatches = cookieHeader.length <= 8192 ? cookieHeader.split(";").map((part) => part.trim()).filter((part) => part.startsWith(CSRF_COOKIE + "=")) : [];
    const csrfCookie = csrfMatches.length === 1 ? csrfMatches[0].slice(CSRF_COOKIE.length + 1) : "";
    const csrfHeader = request.headers.get("x-csrf-token") || "";
    const expectedCsrf = await hashHex(cryptoProvider, "okx-google-reviewer-csrf", sessionSecret);
    if (!/^[a-f0-9]{64}$/.test(csrfCookie) || !sameSecret2(csrfCookie, csrfHeader) || !sameSecret2(csrfCookie, expectedCsrf)) return json2(403, "CSRF_VALIDATION_REQUIRED");
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) return json2(503, "OAUTH_UNAVAILABLE");
    try {
      const sessionHash = await hashHex(cryptoProvider, "okx-google-reviewer-session", sessionSecret);
      await executionLedger.revokeReviewerSession({ sessionHash, now });
      return empty(204, [clearCookie(SESSION_COOKIE, "Lax"), clearCookie(CSRF_COOKIE, "Strict")]);
    } catch {
      return json2(503, "OAUTH_UNAVAILABLE");
    }
  }
  __name(logout, "logout");
  return /* @__PURE__ */ __name(async function handleGoogleReviewerOAuth(request) {
    if (!(request instanceof Request)) return null;
    const url = new URL(request.url);
    if (!liveIssuerCapabilityValid && ((url.pathname === routePrefix + "/start" && request.method === "GET") || (url.pathname === routePrefix + "/callback" && request.method === "GET"))) {
      return json2(503, "LIVE_INTERNAL_RPC_CAPABILITY_REQUIRED");
    }
    if (url.pathname === routePrefix + "/start" && request.method === "GET") return start(request);
    if (diagnosticsEnabled && url.pathname === "/auth/google/sub-diagnostic/start" && request.method === "GET") {
      return start(request, { subDiagnostic: true });
    }
    if (diagnosticsEnabled && url.pathname === "/auth/google/sub-diagnostic/connectivity" && request.method === "GET") return connectivity(request);
    if (diagnosticsEnabled && url.pathname === "/auth/google/sub-diagnostic/jwks" && request.method === "GET") return jwksConnectivity(request);
    if (url.pathname === routePrefix + "/callback" && request.method === "GET") return callback(request);
    if (url.pathname === logoutPath && request.method === "POST") return logout(request);
    return null;
  }, "handleGoogleReviewerOAuth");
}
__name(createGoogleReviewerOAuthHandler, "createGoogleReviewerOAuthHandler");
export { createGoogleReviewerOAuthHandler };
