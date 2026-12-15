import { createGoogleReviewerAuthenticator } from "./google-reviewer-authenticator.js";

export const DEFAULT_GOOGLE_REVIEWER_CLOCK = () => Date.now();

const AUTHENTICATOR_CACHE = new Map();

/**
 * Reuse a verifier (and its JWKS cache) across OAuth start/callback requests
 * handled by the same warm Worker isolate. Cache keys are limited to the
 * public client ID and the configured reviewer subject allowlist.
 */
export function getCachedGoogleReviewerAuthenticator({
  clientId,
  allowedSubjects,
  fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto,
  clock = DEFAULT_GOOGLE_REVIEWER_CLOCK
} = {}) {
  const key = JSON.stringify([clientId, allowedSubjects]);
  const cached = AUTHENTICATOR_CACHE.get(key);
  if (cached && cached.fetchImpl === fetchImpl &&
      cached.cryptoProvider === cryptoProvider && cached.clock === clock) {
    AUTHENTICATOR_CACHE.delete(key);
    AUTHENTICATOR_CACHE.set(key, cached);
    return cached.authenticator;
  }

  const authenticator = createGoogleReviewerAuthenticator({
    clientId, allowedSubjects, fetchImpl, cryptoProvider, clock
  });
  AUTHENTICATOR_CACHE.delete(key);
  AUTHENTICATOR_CACHE.set(key, { fetchImpl, cryptoProvider, clock, authenticator });
  if (AUTHENTICATOR_CACHE.size > 16) {
    AUTHENTICATOR_CACHE.delete(AUTHENTICATOR_CACHE.keys().next().value);
  }
  return authenticator;
}
