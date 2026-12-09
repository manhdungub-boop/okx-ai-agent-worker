const DEDICATED_LIVE_CLIENT = Object.freeze({
  clientIdEnvName: "GOOGLE_LIVE_OAUTH_CLIENT_ID",
  clientSecretEnvName: "GOOGLE_LIVE_OAUTH_CLIENT_SECRET"
});
const SHARED_PREVIEW_CLIENT = Object.freeze({
  clientIdEnvName: "GOOGLE_OAUTH_CLIENT_ID",
  clientSecretEnvName: "GOOGLE_OAUTH_CLIENT_SECRET"
});

/**
 * Select one complete Google OAuth credential pair for Live reviewer login.
 * Reusing the Preview client does not reuse Demo reviewer state: callers must
 * continue to use the Live allowlist, ledger, transaction cookies and session cookies.
 */
export function resolveLiveOAuthClientEnvNames(env = {}) {
  const hasDedicatedPair =
    typeof env.GOOGLE_LIVE_OAUTH_CLIENT_ID === "string" &&
    env.GOOGLE_LIVE_OAUTH_CLIENT_ID.trim().length > 0 &&
    typeof env.GOOGLE_LIVE_OAUTH_CLIENT_SECRET === "string" &&
    env.GOOGLE_LIVE_OAUTH_CLIENT_SECRET.trim().length > 0;
  return hasDedicatedPair ? DEDICATED_LIVE_CLIENT : SHARED_PREVIEW_CLIENT;
}
