function fail(code) { throw new Error(code); }

/**
 * Server-side OIDC approval boundary. The authenticator must verify the JWT
 * signature, issuer, audience, expiry, and reviewer role before this gate
 * supplies the authenticated subject to the durable one-time ledger consume.
 * Never expose this function through a public route without CSRF/origin and
 * request-binding controls.
 */
export function createOkxDemoHumanApprovalGate({ authenticateRequest, ledger, clock = () => Date.now() } = {}) {
  if (typeof authenticateRequest !== "function" ||
      !ledger || typeof ledger.approveIntent !== "function" || typeof ledger.rejectIntent !== "function" ||
      typeof clock !== "function") fail("INVALID_HUMAN_APPROVAL_CONFIGURATION");

  async function reviewerFor(request) {
    const principal = await authenticateRequest(request);
    if (!principal || typeof principal.subject !== "string" || !principal.subject.trim() ||
        !Array.isArray(principal.roles) || !principal.roles.includes("reviewer")) {
      fail("REVIEWER_AUTHENTICATION_REQUIRED");
    }
    const authorization = request?.headers?.get?.("Authorization");
    const match = typeof authorization === "string" ? authorization.match(/^Bearer ([A-Za-z0-9_.-]+)$/) : null;
    if (!match || !match[1]) fail("REVIEWER_ID_TOKEN_REQUIRED");
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("INVALID_APPROVAL_CLOCK");
    return { reviewer:principal.subject, idToken:match[1], now };
  }
  function validate(input) {
    if (!input?.request || typeof input.intentId !== "string" || !input.intentId.trim() ||
        typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.fingerprint) ||
        typeof input.confirmationPhrase !== "string") fail("INVALID_HUMAN_APPROVAL_REQUEST");
  }
  return Object.freeze({
    async approve(input = {}) {
      validate(input);
      const {reviewer,idToken,now}=await reviewerFor(input.request);
      return ledger.approveIntent({
        intentId:input.intentId,fingerprint:input.fingerprint,
        confirmationPhrase:input.confirmationPhrase,reviewer,idToken,now
      });
    },
    async reject(input = {}) {
      validate(input);
      const {reviewer,idToken,now}=await reviewerFor(input.request);
      return ledger.rejectIntent({
        intentId:input.intentId,fingerprint:input.fingerprint,
        confirmationPhrase:input.confirmationPhrase,reviewer,idToken,now
      });
    }
  });
}
