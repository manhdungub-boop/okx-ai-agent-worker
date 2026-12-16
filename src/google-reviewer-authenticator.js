const __name = (fn) => fn;
var MAX_TOKEN_CHARS = 16384;
var MAX_JWKS_BYTES = 65536;
var GOOGLE_OIDC_ISSUER = "https://accounts.google.com";
var GOOGLE_OIDC_JWKS_URI = "https://www.googleapis.com/oauth2/v3/certs";
function fail5(code) {
  throw new Error(code);
}
__name(fail5, "fail");
function decodeBase64Url(segment) {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const base64 = segment.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - segment.length % 4) % 4);
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    if (!bytes.length) return null;
    return bytes;
  } catch {
    return null;
  }
}
__name(decodeBase64Url, "decodeBase64Url");
function parseObject(bytes) {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
__name(parseObject, "parseObject");
function validJwk(jwk, kid) {
  return jwk && typeof jwk === "object" && jwk.kid === kid && jwk.kty === "RSA" && (!jwk.use || jwk.use === "sig") && (!jwk.alg || jwk.alg === "RS256") && (!jwk.key_ops || Array.isArray(jwk.key_ops) && jwk.key_ops.includes("verify")) && !jwk.d && !jwk.p && !jwk.q && !jwk.dp && !jwk.dq && !jwk.qi && !jwk.oth && typeof jwk.n === "string" && typeof jwk.e === "string";
}
__name(validJwk, "validJwk");
function createGoogleReviewerAuthenticator({
  clientId,
  allowedSubjects,
  fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto,
  clock = /* @__PURE__ */ __name(() => Date.now(), "clock"),
  jwksCacheTtlMs = 3e5,
  clockToleranceSeconds = 60
} = {}) {
  const subjectSet = Array.isArray(allowedSubjects) && allowedSubjects.length >= 1 && allowedSubjects.length <= 100 && allowedSubjects.every((value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value)) && new Set(allowedSubjects).size === allowedSubjects.length ? new Set(allowedSubjects) : null;
  if (typeof clientId !== "string" || clientId.trim() !== clientId || clientId.length < 10 || clientId.length > 512 || !subjectSet || typeof fetchImpl !== "function" || !cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" || typeof cryptoProvider.subtle.verify !== "function" || typeof clock !== "function" || !Number.isSafeInteger(jwksCacheTtlMs) || jwksCacheTtlMs < 1e3 || jwksCacheTtlMs > 36e5 || !Number.isInteger(clockToleranceSeconds) || clockToleranceSeconds < 0 || clockToleranceSeconds > 300) {
    fail5("GOOGLE_REVIEWER_CONFIGURATION_INVALID");
  }
  let cachedJwks = null;
  let cachedUntil = 0;
  let lastUnknownKidRefreshAt = Number.NEGATIVE_INFINITY;
  let jwksFetchPromise = null;
  const unknownKidRefreshCooldownMs = 30000;

  async function fetchJwks(now) {
    if (jwksFetchPromise) return jwksFetchPromise;
    const pending = (async () => {
      let response;
      try {
        response = await fetchImpl(GOOGLE_OIDC_JWKS_URI, {
          method: "GET",
          redirect: "manual",
          headers: { accept: "application/json" }
        });
      } catch {
        fail5("GOOGLE_JWKS_UNAVAILABLE");
      }
      if (!response || response.status !== 200 || response.ok !== true) fail5("GOOGLE_JWKS_UNAVAILABLE");
      const contentType = response.headers?.get?.("content-type") ?? "";
      if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) fail5("GOOGLE_JWKS_CONTENT_TYPE_INVALID");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || bytes.byteLength > MAX_JWKS_BYTES) fail5("GOOGLE_JWKS_SIZE_INVALID");
      const parsed = parseObject(bytes);
      if (!parsed || !Array.isArray(parsed.keys) || !parsed.keys.length) fail5("GOOGLE_JWKS_INVALID");
      cachedJwks = parsed;
      cachedUntil = now + jwksCacheTtlMs;
      return cachedJwks;
    })();
    jwksFetchPromise = pending;
    try {
      return await pending;
    } finally {
      if (jwksFetchPromise === pending) jwksFetchPromise = null;
    }
  }
  async function getJwks(now) {
    if (cachedJwks && now < cachedUntil) return cachedJwks;
    return fetchJwks(now);
  }
  let unknownKidCooldownRetryUsed = false;
  async function refreshJwksForUnknownKid(now) {
    if (jwksFetchPromise) return jwksFetchPromise;
    if (now - lastUnknownKidRefreshAt < unknownKidRefreshCooldownMs) {
      // Permit one bounded second fetch during the cooldown. Google may have
      // published the rotated key just after the first refresh returned its
      // previous JWKS document; a callback retry must be able to observe it.
      if (unknownKidCooldownRetryUsed) return cachedJwks;
      unknownKidCooldownRetryUsed = true;
    } else {
      unknownKidCooldownRetryUsed = false;
    }
    lastUnknownKidRefreshAt = now;
    return fetchJwks(now);
  }
  __name(getJwks, "getJwks");
  __name(refreshJwksForUnknownKid, "refreshJwksForUnknownKid");
  return /* @__PURE__ */ __name(async function authenticateGoogleReviewer(request, { expectedNonce, diagnosticEmail } = {}) {
    if (expectedNonce !== void 0 && (typeof expectedNonce !== "string" || !/^[A-Za-z0-9._~-]{16,256}$/.test(expectedNonce))) return null;
    const authorization = request?.headers?.get?.("Authorization");
    if (typeof authorization !== "string" || authorization.length > MAX_TOKEN_CHARS + 7) return null;
    const match = authorization.match(/^Bearer ([A-Za-z0-9_.-]+)$/);
    if (!match || match[1].length > MAX_TOKEN_CHARS) return null;
    const parts = match[1].split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedClaims, encodedSignature] = parts;
    const headerBytes = decodeBase64Url(encodedHeader);
    const claimsBytes = decodeBase64Url(encodedClaims);
    const signature = decodeBase64Url(encodedSignature);
    if (!headerBytes || !claimsBytes || !signature) return null;
    const header = parseObject(headerBytes);
    const claims = parseObject(claimsBytes);
    if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid || header.typ !== void 0 && header.typ !== "JWT" || Object.keys(header).some((key) => !["alg", "kid", "typ"].includes(key))) return null;
    const nowMs = clock();
    if (!Number.isFinite(nowMs) || nowMs <= 0) fail5("INVALID_GOOGLE_OIDC_CLOCK");
    const now = Math.floor(nowMs / 1e3);
    let jwks = await getJwks(nowMs);
    let matching = jwks.keys.filter((key) => key?.kid === header.kid);
    if (matching.length === 0) {
      const refreshed = await refreshJwksForUnknownKid(nowMs);
      if (refreshed) {
        jwks = refreshed;
        matching = jwks.keys.filter((key) => key?.kid === header.kid);
      }
    }
    if (matching.length !== 1 || !validJwk(matching[0], header.kid)) return null;
    let publicKey;
    try {
      publicKey = await cryptoProvider.subtle.importKey(
        "jwk",
        matching[0],
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
    } catch {
      return null;
    }
    let valid = false;
    try {
      valid = await cryptoProvider.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        publicKey,
        signature,
        new TextEncoder().encode(encodedHeader + "." + encodedClaims)
      );
    } catch {
      return null;
    }
    if (!valid) return null;
    const aud = claims.aud;
    const audienceMatches = typeof aud === "string" ? aud === clientId : Array.isArray(aud) && aud.every((value) => typeof value === "string") && aud.includes(clientId);
    const authorizedPartyMatches = claims.azp === void 0 ? !Array.isArray(aud) : claims.azp === clientId;
    const tolerance = clockToleranceSeconds;
    const diagnosticRequested = diagnosticEmail !== void 0;
    const normalizedDiagnosticEmail = typeof diagnosticEmail === "string" ? diagnosticEmail.trim().toLowerCase() : "";
    const diagnosticEmailValid = normalizedDiagnosticEmail.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedDiagnosticEmail);
    const validSubject = typeof claims.sub === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(claims.sub);
    if (claims.iss !== GOOGLE_OIDC_ISSUER || !audienceMatches || !authorizedPartyMatches || !validSubject || !diagnosticRequested && !subjectSet.has(claims.sub) || diagnosticRequested && (!diagnosticEmailValid || claims.email_verified !== true || typeof claims.email !== "string" || claims.email.trim().toLowerCase() !== normalizedDiagnosticEmail) || !Number.isFinite(claims.exp) || claims.exp <= now - tolerance || !Number.isFinite(claims.iat) || claims.iat > now + tolerance || claims.exp <= claims.iat || claims.nbf !== void 0 && (!Number.isFinite(claims.nbf) || claims.nbf > now + tolerance) || expectedNonce !== void 0 && claims.nonce !== expectedNonce) return null;
    if (diagnosticRequested) {
      return Object.freeze({ subject: claims.sub, roles: Object.freeze([]), diagnostic: true });
    }
    return Object.freeze({ subject: claims.sub, roles: Object.freeze(["reviewer"]) });
  }, "authenticateGoogleReviewer");
}
__name(createGoogleReviewerAuthenticator, "createGoogleReviewerAuthenticator");
export { GOOGLE_OIDC_ISSUER, GOOGLE_OIDC_JWKS_URI, createGoogleReviewerAuthenticator };
