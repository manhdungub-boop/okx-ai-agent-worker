function fail(code) { throw new Error(code); }
const text=value=>typeof value==="string"&&value.trim().length>0;

/**
 * Bridges a Google OIDC-authenticated reviewer request to the Durable Object
 * approval RPC. The Durable Object independently verifies the same ID token
 * and derives the durable reviewer subject; caller-supplied identities are ignored.
 */
export function createOkxDemoDurableApprovalGate({ledger,authenticateRequest}={}) {
  if(!ledger||typeof ledger.approveIntent!=="function"||typeof ledger.rejectIntent!=="function"||
      typeof authenticateRequest!=="function") fail("INVALID_DURABLE_APPROVAL_GATE");

  async function principalFor(request) {
    if(!request||typeof request.headers?.get!=="function") return null;
    let principal;
    try { principal=await authenticateRequest(request); }
    catch { return null; }
    if(!principal||!text(principal.subject)||!Array.isArray(principal.roles)||
        !principal.roles.includes("reviewer")) return null;
    if(typeof principal.sessionSecret==="string"&&/^[A-Za-z0-9_-]{43}$/.test(principal.sessionSecret)){
      return {subject:principal.subject,sessionSecret:principal.sessionSecret};
    }
    const authorization=request.headers.get("Authorization");
    const match=typeof authorization==="string"?authorization.match(/^Bearer ([A-Za-z0-9_.-]+)$/):null;
    if(!match||!match[1]) return null;
    return {subject:principal.subject,idToken:match[1]};
  }

  async function approve({request,intentId,fingerprint,confirmationPhrase}={}) {
    const principal=await principalFor(request);
    if(!principal) return Object.freeze({approved:false,reason:"AUTHENTICATION_REQUIRED"});
    try {
      return await ledger.approveIntent({
        intentId,fingerprint,confirmationPhrase,...(principal.sessionSecret?{sessionSecret:principal.sessionSecret}:{idToken:principal.idToken})
      });
    } catch {
      return Object.freeze({approved:false,reason:"DURABLE_APPROVAL_FAILED"});
    }
  }

  async function reject({request,intentId,fingerprint,confirmationPhrase}={}) {
    const principal=await principalFor(request);
    if(!principal) return Object.freeze({rejected:false,reason:"AUTHENTICATION_REQUIRED"});
    try {
      return await ledger.rejectIntent({
        intentId,fingerprint,confirmationPhrase,...(principal.sessionSecret?{sessionSecret:principal.sessionSecret}:{idToken:principal.idToken})
      });
    } catch {
      return Object.freeze({rejected:false,reason:"DURABLE_REJECTION_FAILED"});
    }
  }

  return Object.freeze({approve,reject});
}
