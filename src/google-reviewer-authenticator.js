const MAX_TOKEN_CHARS = 16384;
const MAX_JWKS_BYTES = 65536;
export const GOOGLE_OIDC_ISSUER = "https://accounts.google.com";
export const GOOGLE_OIDC_JWKS_URI = "https://www.googleapis.com/oauth2/v3/certs";

function fail(code) { throw new Error(code); }
function decodeBase64Url(segment) {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const base64 = segment.replaceAll("-", "+").replaceAll("_", "/") +
      "=".repeat((4 - segment.length % 4) % 4);
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    if (!bytes.length) return null;
    return bytes;
  } catch { return null; }
}
function parseObject(bytes) {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
function validJwk(jwk, kid) {
  return jwk && typeof jwk === "object" && jwk.kid === kid &&
    jwk.kty === "RSA" && (!jwk.use || jwk.use === "sig") &&
    (!jwk.alg || jwk.alg === "RS256") &&
    (!jwk.key_ops || Array.isArray(jwk.key_ops) && jwk.key_ops.includes("verify")) &&
    !jwk.d && !jwk.p && !jwk.q && !jwk.dp && !jwk.dq && !jwk.qi && !jwk.oth &&
    typeof jwk.n === "string" && typeof jwk.e === "string";
}

/**
 * Worker-compatible Google OIDC reviewer verifier. Google issuer and JWKS
 * URI are fixed source trust anchors. Reviewer role is derived only from the
 * server-side Google subject allowlist; token-supplied roles are ignored.
 */
export function createGoogleReviewerAuthenticator({
  clientId, allowedSubjects, fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto, clock = () => Date.now(),
  jwksCacheTtlMs = 300000, clockToleranceSeconds = 60
} = {}) {
  const subjectSet = Array.isArray(allowedSubjects) &&
    allowedSubjects.length >= 1 && allowedSubjects.length <= 100 &&
    allowedSubjects.every(value => typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value)) &&
    new Set(allowedSubjects).size === allowedSubjects.length ? new Set(allowedSubjects) : null;
  if (typeof clientId !== "string" || clientId.trim() !== clientId ||
      clientId.length < 10 || clientId.length > 512 || !subjectSet ||
      typeof fetchImpl !== "function" ||
      !cryptoProvider?.subtle || typeof cryptoProvider.subtle.importKey !== "function" ||
      typeof cryptoProvider.subtle.verify !== "function" ||
      typeof clock !== "function" ||
      !Number.isSafeInteger(jwksCacheTtlMs) || jwksCacheTtlMs < 1000 || jwksCacheTtlMs > 3600000 ||
      !Number.isInteger(clockToleranceSeconds) || clockToleranceSeconds < 0 || clockToleranceSeconds > 300) {
    fail("GOOGLE_REVIEWER_CONFIGURATION_INVALID");
  }

  let cachedJwks = null;
  let cachedUntil = 0;
  async function getJwks(now) {
    if (cachedJwks && now < cachedUntil) return cachedJwks;
    const response = await fetchImpl(GOOGLE_OIDC_JWKS_URI, {
      method: "GET", redirect: "error", headers: { accept: "application/json" }
    });
    if (!response || response.status !== 200 || response.ok !== true) fail("GOOGLE_JWKS_UNAVAILABLE");
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType)) fail("GOOGLE_JWKS_CONTENT_TYPE_INVALID");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.byteLength > MAX_JWKS_BYTES) fail("GOOGLE_JWKS_SIZE_INVALID");
    const parsed = parseObject(bytes);
    if (!parsed || !Array.isArray(parsed.keys) || !parsed.keys.length) fail("GOOGLE_JWKS_INVALID");
    cachedJwks = parsed;
    cachedUntil = now + jwksCacheTtlMs;
    return cachedJwks;
  }

  return async function authenticateGoogleReviewer(request) {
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
    if (!header || !claims || header.alg !== "RS256" ||
        typeof header.kid !== "string" || !header.kid ||
        (header.typ !== undefined && header.typ !== "JWT") ||
        Object.keys(header).some(key => !["alg", "kid", "typ"].includes(key))) return null;

    const nowMs = clock();
    if (!Number.isFinite(nowMs) || nowMs <= 0) fail("INVALID_GOOGLE_OIDC_CLOCK");
    const now = Math.floor(nowMs / 1000);
    const jwks = await getJwks(nowMs);
    const matching = jwks.keys.filter(key => key?.kid === header.kid);
    if (matching.length !== 1 || !validJwk(matching[0], header.kid)) return null;

    let publicKey;
    try {
      publicKey = await cryptoProvider.subtle.importKey(
        "jwk", matching[0], { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
      );
    } catch { return null; }
    let valid = false;
    try {
      valid = await cryptoProvider.subtle.verify(
        "RSASSA-PKCS1-v1_5", publicKey, signature,
        new TextEncoder().encode(encodedHeader + "." + encodedClaims)
      );
    } catch { return null; }
    if (!valid) return null;

    const aud = claims.aud;
    const audienceMatches = typeof aud === "string" ? aud === clientId :
      Array.isArray(aud) && aud.every(value => typeof value === "string") && aud.includes(clientId);
    const authorizedPartyMatches = claims.azp === undefined
      ? !Array.isArray(aud)
      : claims.azp === clientId;
    const tolerance = clockToleranceSeconds;
    if (claims.iss !== GOOGLE_OIDC_ISSUER || !audienceMatches || !authorizedPartyMatches ||
        typeof claims.sub !== "string" || !subjectSet.has(claims.sub) ||
        !Number.isFinite(claims.exp) || claims.exp <= now - tolerance ||
        !Number.isFinite(claims.iat) || claims.iat > now + tolerance ||
        claims.exp <= claims.iat ||
        (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + tolerance))) return null;

    return Object.freeze({ subject: claims.sub, roles: Object.freeze(["reviewer"]) });
  };
}
