function fail(code) { throw new Error(code); }
const validScope = value =>
  typeof value === "string" &&
  /^okx-live-reviewer-[a-z0-9-]{1,96}$/.test(value) &&
  !value.includes("demo");

export function okxLiveReviewerObjectName(scopeId) {
  if (!validScope(scopeId)) fail("INVALID_LIVE_REVIEWER_SCOPE");
  return "okx-live-reviewer-v1:" + scopeId;
}

/**
 * Live reviewer sessions require their own Durable Object namespace and scope.
 * This intentionally has no Demo namespace fallback.
 */
export function getOkxLiveReviewerLedgerStub(env, previewNamespace = null) {
  // A Preview can use ctx.exports for its automatically isolated namespace.
  // Existing sandbox deployments keep their explicitly configured env binding.
  const namespace = env?.OKX_LIVE_REVIEWER_LEDGER ?? previewNamespace;
  const scopeId = env?.OKX_LIVE_REVIEWER_SCOPE_ID;
  if (!validScope(scopeId) || !namespace ||
      typeof namespace.idFromName !== "function" ||
      typeof namespace.get !== "function") {
    fail("LIVE_REVIEWER_LEDGER_BINDING_REQUIRED");
  }
  return namespace.get(namespace.idFromName(okxLiveReviewerObjectName(scopeId)));
}
