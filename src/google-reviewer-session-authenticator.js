const __name = (fn) => fn;
var DEFAULT_SESSION_COOKIE2 = "__Host-okx_reviewer_session";
var SESSION_IDLE_MS2 = 30 * 60 * 1e3;
function readSessionSecret(request, cookieName = DEFAULT_SESSION_COOKIE2) {
  const header = request?.headers?.get?.("cookie") || "";
  if (header.length > 8192) return null;
  const matches = header.split(";").map((part) => part.trim()).filter((part) => part.startsWith(cookieName + "="));
  if (matches.length !== 1) return null;
  const secret = matches[0].slice(cookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(secret) ? secret : null;
}
__name(readSessionSecret, "readSessionSecret");
async function hashHex2(cryptoProvider, purpose, value) {
  const digest = await cryptoProvider.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(purpose + ":v1:" + value)
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
__name(hashHex2, "hashHex");
function createGoogleReviewerSessionAuthenticator({
  executionLedger,
  cryptoProvider = globalThis.crypto,
  clock = /* @__PURE__ */ __name(() => Date.now(), "clock"),
  cookieName = DEFAULT_SESSION_COOKIE2
} = {}) {
  if (typeof cookieName !== "string" || !/^__Host-[A-Za-z0-9_-]{1,100}$/.test(cookieName)) {
    throw new Error("GOOGLE_REVIEWER_SESSION_CONFIGURATION_INVALID");
  }
  if (!executionLedger || typeof executionLedger.resolveReviewerSession !== "function" || typeof executionLedger.touchReviewerSession !== "function" || !cryptoProvider?.subtle || typeof cryptoProvider.subtle.digest !== "function" || typeof clock !== "function") {
    throw new Error("GOOGLE_REVIEWER_SESSION_CONFIGURATION_INVALID");
  }
  return /* @__PURE__ */ __name(async function authenticateGoogleReviewerSession(request) {
    const sessionSecret = readSessionSecret(request, cookieName);
    if (!sessionSecret) return null;
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) return null;
    try {
      const sessionHash = await hashHex2(cryptoProvider, "okx-google-reviewer-session", sessionSecret);
      const session = await executionLedger.resolveReviewerSession({ sessionHash, now });
      if (!session || typeof session.subject !== "string" || !session.subject.trim() || !Number.isSafeInteger(session.absoluteExpiresAt) || now >= session.absoluteExpiresAt || !Number.isSafeInteger(session.idleExpiresAt) || now >= session.idleExpiresAt) return null;
      const touched = await executionLedger.touchReviewerSession({ sessionHash });
      if (!touched || touched.subject !== session.subject || !Number.isSafeInteger(touched.absoluteExpiresAt) || now >= touched.absoluteExpiresAt || !Number.isSafeInteger(touched.idleExpiresAt) || now >= touched.idleExpiresAt) return null;
      const csrfToken = await hashHex2(cryptoProvider, "okx-google-reviewer-csrf", sessionSecret);
      return Object.freeze({
        subject: session.subject,
        roles: Object.freeze(["reviewer"]),
        sessionSecret,
        csrfToken
      });
    } catch {
      return null;
    }
  }, "authenticateGoogleReviewerSession");
}
__name(createGoogleReviewerSessionAuthenticator, "createGoogleReviewerSessionAuthenticator");
export { createGoogleReviewerSessionAuthenticator };
