import { DurableObject } from "cloudflare:workers";
import { createOkxLiveReviewerLedgerRpcClass } from "./okx-live-reviewer-durable-object.js";
import { runOkxLiveExecutionMonitorCron } from "./okx-live-execution-monitor-cron.js";
import { createOkxLiveExecutionMonitorCronAuthHandler } from "./okx-live-execution-monitor-cron-auth.js";
import { getOkxLiveReviewerLedgerStub } from "./okx-live-reviewer-ledger-binding.js";
import { createOkxLiveExecutionMonitorSandboxRouter } from "./okx-live-execution-monitor-sandbox-router.js";
import { createOkxLiveExecutionMonitorRpcPingHandler } from "./okx-live-execution-monitor-rpc-ping.js";

// This isolated sandbox exports exactly one Durable Object class.
export const OkxLiveReviewerLedger = createOkxLiveReviewerLedgerRpcClass(DurableObject);

const routePublicRequest = createOkxLiveExecutionMonitorSandboxRouter();

const handleRpcPing = createOkxLiveExecutionMonitorRpcPingHandler({
  getLedgerStub: (env, context) => getOkxLiveReviewerLedgerStub(env, context?.exports?.OkxLiveReviewerLedger)
});

const handleMonitor = createOkxLiveExecutionMonitorCronAuthHandler({
  runCron: (env, context) => runOkxLiveExecutionMonitorCron(
    env,
    undefined,
    getOkxLiveReviewerLedgerStub(env, context?.exports?.OkxLiveReviewerLedger)
  )
});

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    if (url.pathname === "/api/internal/live/execution/rpc/ping") {
      return handleRpcPing(request, env, context);
    }
    if (url.pathname === "/api/internal/live/execution/reconcile/cron") {
      return handleMonitor(request, env, context);
    }
    return routePublicRequest(request);
  }
};
