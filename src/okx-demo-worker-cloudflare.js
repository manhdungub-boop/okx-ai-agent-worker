import { DurableObject } from "cloudflare:workers";
import worker from "./okx-demo-worker.js";
import { createOkxDemoSnapshotLedgerRpcClass } from "./okx-demo-worker-durable-object.js";
import { createOkxDemoExecutionLedgerRpcClass } from "./okx-demo-execution-durable-object.js";
import { createGoogleReviewerSessionAuthenticator } from "./google-reviewer-session-authenticator.js";
import { getOkxDemoExecutionLedgerStub } from "./okx-demo-execution-ledger-binding.js";
import { createOkxLiveReadOnlyAccountHandler } from "./okx-live-readonly-handler.js";

export const OkxDemoSnapshotLedger = createOkxDemoSnapshotLedgerRpcClass(DurableObject);
export const OkxDemoExecutionLedger = createOkxDemoExecutionLedgerRpcClass(DurableObject);

async function handleLiveReadOnly(request, env) {
  const scopeId = env?.OKX_DEMO_EXECUTION_ENABLED === "true"
    ? env?.OKX_DEMO_EXECUTION_SCOPE_ID
    : env?.OKX_DEMO_OAUTH_SCOPE_ID;
  if (typeof scopeId !== "string" || !scopeId.trim()) {
    return new Response(JSON.stringify({ error: "LIVE_ACCOUNT_READ_UNAVAILABLE" }), {
      status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
  try {
    const ledger = getOkxDemoExecutionLedgerStub(env, scopeId);
    const authenticateRequest = createGoogleReviewerSessionAuthenticator({
      executionLedger: ledger, cryptoProvider: globalThis.crypto, clock: () => Date.now()
    });
    const handler = createOkxLiveReadOnlyAccountHandler({
      env, authenticateRequest, fetchImpl: globalThis.fetch,
      cryptoProvider: globalThis.crypto, clock: () => Date.now()
    });
    return await handler(request);
  } catch {
    return new Response(JSON.stringify({ error: "LIVE_ACCOUNT_READ_UNAVAILABLE" }), {
      status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
}

const wrappedWorker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/live/account/health") return handleLiveReadOnly(request, env);
    return worker.fetch(request, env, ctx);
  },
  async scheduled(event, env, ctx) {
    if (typeof worker.scheduled === "function") return worker.scheduled(event, env, ctx);
  }
};
export default wrappedWorker;
