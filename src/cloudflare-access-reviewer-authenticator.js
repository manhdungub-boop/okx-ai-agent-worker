const __name = (fn) => fn;
var SUBJECT = "cloudflare-access-owner";
var SESSION_ABSOLUTE_MS2 = 12 * 60 * 60 * 1e3;
var SESSION_IDLE_MS3 = 30 * 60 * 1e3;
function fail19(code) {
  throw new Error(code);
}
__name(fail19, "fail");
function base64Url2(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], hasB = i + 1 < bytes.length, hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0, c = hasC ? bytes[i + 2] : 0;
    out += alphabet[a >> 2] + alphabet[(a & 3) << 4 | b >> 4];
    if (hasB) out += alphabet[(b & 15) << 2 | c >> 6];
    if (hasC) out += alphabet[c & 63];
  }
  return out;
}
__name(base64Url2, "base64Url");
async function digestHex(cryptoProvider, value) {
  const bytes = new Uint8Array(await cryptoProvider.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
__name(digestHex, "digestHex");
async function sessionSecretForAssertion(cryptoProvider, assertion) {
  const digest = new Uint8Array(await cryptoProvider.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("okx-cloudflare-access-reviewer:v1:" + assertion)
  ));
  return base64Url2(digest);
}
__name(sessionSecretForAssertion, "sessionSecretForAssertion");
var normalizeEmail = /* @__PURE__ */ __name((value) => typeof value === "string" ? value.trim().toLowerCase() : "", "normalizeEmail");
function createCloudflareAccessReviewerAuthenticator({
  executionLedger,
  identity,
  expectedEmail,
  cryptoProvider = globalThis.crypto,
  clock = /* @__PURE__ */ __name(() => Date.now(), "clock"),
  subject = SUBJECT
} = {}) {
  const ownerEmail = normalizeEmail(expectedEmail);
  if (!executionLedger || typeof executionLedger.createReviewerSession !== "function" || typeof executionLedger.resolveReviewerSession !== "function" || typeof executionLedger.touchReviewerSession !== "function" || !ownerEmail || ownerEmail.length > 254 || normalizeEmail(identity?.email) !== ownerEmail || !cryptoProvider?.subtle || typeof cryptoProvider.subtle.digest !== "function" || typeof clock !== "function" || typeof subject !== "string" || !subject.trim() || subject.length > 256) {
    fail19("CLOUDFLARE_ACCESS_REVIEWER_CONFIGURATION_INVALID");
  }
  let cached = null;
  return /* @__PURE__ */ __name(async function authenticateCloudflareAccessReviewer(request) {
    if (cached) return cached;
    cached = (async () => {
      const assertion = request?.headers?.get?.("Cf-Access-Jwt-Assertion");
      if (typeof assertion !== "string" || assertion.length < 64 || assertion.length > 16384) return null;
      const now = clock();
      if (!Number.isSafeInteger(now) || now <= 0) return null;
      try {
        const sessionSecret = await sessionSecretForAssertion(cryptoProvider, assertion);
        const sessionHash = await digestHex(cryptoProvider, "okx-google-reviewer-session:v1:" + sessionSecret);
        const session = await executionLedger.resolveReviewerSession({ sessionHash, now });
        if (session && session.subject === subject && now < session.absoluteExpiresAt && now < session.idleExpiresAt) {
          const touched = await executionLedger.touchReviewerSession({ sessionHash });
          if (!touched || touched.subject !== subject) return null;
        } else {
          await executionLedger.createReviewerSession({
            sessionHash,
            subject,
            createdAt: now,
            now,
            absoluteExpiresAt: now + SESSION_ABSOLUTE_MS2,
            idleExpiresAt: now + SESSION_IDLE_MS3
          });
        }
        const csrfToken = await digestHex(cryptoProvider, "okx-google-reviewer-csrf:v1:" + sessionSecret);
        return Object.freeze({
          subject,
          roles: Object.freeze(["reviewer"]),
          sessionSecret,
          csrfToken,
          authMethod: "cloudflare_access"
        });
      } catch {
        return null;
      }
    })();
    return cached;
  }, "authenticateCloudflareAccessReviewer");
}
__name(createCloudflareAccessReviewerAuthenticator, "createCloudflareAccessReviewerAuthenticator");
export { createCloudflareAccessReviewerAuthenticator };
