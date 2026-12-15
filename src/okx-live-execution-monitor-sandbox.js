import { DurableObject } from "cloudflare:workers";
import { createOkxLiveReviewerLedgerRpcClass } from "./okx-live-reviewer-durable-object.js";
import { runOkxLiveExecutionMonitorCron } from "./okx-live-execution-monitor-cron.js";
import { createOkxLiveExecutionMonitorCronAuthHandler } from "./okx-live-execution-monitor-cron-auth.js";
import { getOkxLiveReviewerLedgerStub } from "./okx-live-reviewer-ledger-binding.js";
import { createOkxLiveExecutionMonitorSandboxRouter } from "./okx-live-execution-monitor-sandbox-router.js";

// This isolated sandbox exports exactly one Durable Object class.
export const OkxLiveReviewerLedger = createOkxLiveReviewerLedgerRpcClass(DurableObject);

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
    if (url.pathname === "/api/internal/live/execution/reconcile/cron") {
      return handleMonitor(request, env, context);
    }
    const executionLedger = getOkxLiveReviewerLedgerStub(
      env,
      context?.exports?.OkxLiveReviewerLedger
    );
    const route = createOkxLiveExecutionMonitorSandboxRouter({ env, executionLedger });
    return route(request);
  }
};
